import { env } from '../config/env.js';
import { Restaurant } from '../models/Restaurant.js';
import { OrderConfirmation } from '../models/OrderConfirmation.js';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, uid } from '../middleware/auth.js';
import { parse } from '../middleware/validate.js';
import { Conversation } from '../models/Conversation.js';
import { runGenieTurn } from '../agent/genie.js';
import { Errors } from '../utils/errors.js';
import { User } from '../models/User.js';
import { usualOrder } from '../services/orderService.js';

export const genieRouter = Router();
genieRouter.use(requireAuth);

/** POST /api/genie/chat — Server-Sent Events stream of agent events for one user turn. */
genieRouter.post('/chat', async (req, res) => {
  const body = parse(z.object({ message: z.string().trim().min(1).max(1000), conversationId: z.string().max(40).optional() }), req.body);
  const userId = uid(req);
  if (body.conversationId && !(await Conversation.exists({ conversationId: body.conversationId, userId }))) throw Errors.notFound('Conversation');
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  const send = (e: { type: string }) => {
    if (!res.writableEnded) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
  };
  await runGenieTurn(userId, body.message, { conversationId: body.conversationId, emit: send });
  res.end();
});

/** Non-streaming variant (handy for scripts/tests). */
genieRouter.post('/message', async (req, res) => {
  const body = parse(z.object({ message: z.string().trim().min(1).max(1000), conversationId: z.string().max(40).optional() }), req.body);
  const events: unknown[] = [];
  const r = await runGenieTurn(uid(req), body.message, { conversationId: body.conversationId, emit: (e) => e.type !== 'text' && events.push(e) });
  res.json({ ok: true, ...r, events });
});

/** G2: the user's usual (most frequent past basket), for the "your usual from …?" suggestion. */
/** G2: clear order memory — "your usual" ignores everything ordered before now. Orders themselves are kept. */
genieRouter.delete('/usual', async (req, res) => {
  await User.updateOne({ _id: uid(req) }, { $set: { memoryClearedAt: new Date() } });
  res.json({ ok: true, usual: null });
});
genieRouter.get('/usual', async (req, res) => {
  const u = await usualOrder(uid(req));
  res.json({ ok: true, usual: u ? { restaurantName: u.restaurantName, items: u.items.map((i) => ({ name: i.name, quantity: i.quantity })), timesOrdered: u.timesOrdered } : null });
});

genieRouter.get('/conversations', async (req, res) => {
  const list = await Conversation.find({ userId: uid(req) }).sort({ updatedAt: -1 }).limit(50).select('conversationId title updatedAt createdAt').lean();
  res.json({ ok: true, conversations: list });
});
genieRouter.get('/conversations/:id', async (req, res) => {
  const c = await Conversation.findOne({ conversationId: req.params.id, userId: uid(req) }).select('conversationId title messages updatedAt state').lean();
  if (!c) throw Errors.notFound('Conversation');
  // Restore a still-valid pending preview after a reload (read-only; nothing is created or confirmed here).
  let pendingPreview = null;
  const pid = (c.state as any)?.pending?.confirmationId;
  if (pid) {
    const conf: any = await OrderConfirmation.findOne({ confirmationId: pid, userId: uid(req), status: 'pending', expiresAt: { $gt: new Date() } }).lean();
    if (conf) {
      const rest: any = await Restaurant.findOne({ restaurantId: conf.restaurantId }).select('restaurantId name locality city').lean();
      pendingPreview = {
        ok: true,
        confirmationId: conf.confirmationId,
        restaurant: rest ? { restaurantId: rest.restaurantId, name: rest.name, locality: rest.locality, city: rest.city } : { restaurantId: conf.restaurantId },
        items: conf.items,
        pricing: conf.pricing,
        etaMinutes: conf.etaMinutes,
        distanceKm: conf.distanceKm,
        requiresHighValueConfirmation: conf.requiresHighValueConfirmation,
        requiresAllergenAcknowledgement: conf.requiresAllergenAcknowledgement,
        unverifiedAllergenDishes: conf.unverifiedAllergenDishes ?? [],
        highValueThreshold: env.HIGH_VALUE_THRESHOLD,
        violations: [],
        expiresAt: conf.expiresAt,
      };
    }
  }
  const { state: _state, ...conversation } = c as any;
  res.json({ ok: true, conversation, pendingPreview });
});
genieRouter.delete('/conversations/:id', async (req, res) => {
  const r = await Conversation.deleteOne({ conversationId: req.params.id, userId: uid(req) });
  if (!r.deletedCount) throw Errors.notFound('Conversation');
  res.json({ ok: true });
});
