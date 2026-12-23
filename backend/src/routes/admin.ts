import { invalidateCatalogCache } from '../services/catalogService.js';
import { Router, type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { env } from '../config/env.js';
import { Restaurant } from '../models/Restaurant.js';
import { Dish } from '../models/Dish.js';
import { parse } from '../middleware/validate.js';
import { Errors } from '../utils/errors.js';

/**
 * Operator endpoints to mark restaurants closed / dishes out of stock (the source dataset has no
 * opening hours or stock data). Protected by ADMIN_API_KEY; disabled when the key is not set.
 */
function requireAdmin(req: Request, _res: Response, next: NextFunction) {
  const key = env.ADMIN_API_KEY;
  const given = String(req.headers['x-admin-key'] ?? '');
  if (!key) return next(Errors.forbidden('Admin API disabled (ADMIN_API_KEY not set)'));
  const ok = given.length === key.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(key));
  next(ok ? undefined : Errors.forbidden('Invalid admin key'));
}

export const adminRouter = Router();
adminRouter.use(requireAdmin);
adminRouter.patch('/restaurants/:id', async (req, res) => {
  const body = parse(z.object({ isOpen: z.boolean() }), req.body);
  const r = await Restaurant.findOneAndUpdate({ restaurantId: req.params.id }, { $set: body }, { returnDocument: 'after' }).lean();
  if (!r) throw Errors.notFound('Restaurant');
  invalidateCatalogCache(); // search reads a cached catalogue
  res.json({ ok: true, restaurantId: r.restaurantId, isOpen: r.isOpen });
});
adminRouter.patch('/dishes/:id', async (req, res) => {
  const body = parse(z.object({ inStock: z.boolean().optional(), price: z.number().positive().optional() }), req.body);
  const d = await Dish.findOneAndUpdate({ dishId: req.params.id }, { $set: body }, { returnDocument: 'after' }).lean();
  if (!d) throw Errors.notFound('Dish');
  invalidateCatalogCache();
  res.json({ ok: true, dishId: d.dishId, inStock: d.inStock, price: d.price });
});

// ---- FIFO order queue (operator) ----
adminRouter.get('/queue', async (_req, res) => {
  const { kitchenQueueSnapshot } = await import('../services/orderService.js');
  res.json({ ok: true, queue: await kitchenQueueSnapshot() });
});
adminRouter.get('/queue/peek', async (_req, res) => {
  const { kitchenQueueSnapshot } = await import('../services/orderService.js');
  const q = await kitchenQueueSnapshot();
  res.json({ ok: true, empty: !q.next, next: q.next, size: q.size });
});
adminRouter.post('/queue/dequeue', async (_req, res) => {
  const { dequeueNextOrder } = await import('../services/orderService.js');
  res.json({ ok: true, processed: await dequeueNextOrder() });
});
