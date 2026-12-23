import { Router } from 'express';
import mongoose from 'mongoose';
import { Notification } from '../models/Notification.js';
import { listNotifications } from '../services/notificationService.js';
import { Errors } from '../utils/errors.js';
import { z } from 'zod';
import { requireAuth, uid } from '../middleware/auth.js';
import { parse } from '../middleware/validate.js';
import { addToCart, clearCart, viewCart } from '../services/cartService.js';
import { PAYMENT_METHODS } from '../models/Order.js';
import { completeDemoPayment, parseDemoQr, paymentConfig, startPayment, switchToCod } from '../services/paymentService.js';
import { kitchenQueueState, onPaymentSucceeded, orderView } from '../services/orderService.js';
import { addToGroup, createShare, getGroup, removeFromGroup, revokeShare } from '../services/groupService.js';
import { cancelOrder, listOrders, orderEvents, placeOrder, previewOrder, trackOrder } from '../services/orderService.js';

export const cartRouter = Router();
cartRouter.use(requireAuth);
cartRouter.get('/', async (req, res) => res.json({ ok: true, cart: await viewCart(uid(req)) }));
cartRouter.post('/items', async (req, res) => {
  const body = parse(
    z.object({ dishId: z.string().min(3).max(40), quantity: z.number().int().min(0).max(20).default(1), mode: z.enum(['increment', 'set']).default('increment'), replaceCart: z.boolean().default(false) }),
    req.body,
  );
  res.json({ ok: true, cart: await addToCart(uid(req), body) });
});
cartRouter.delete('/', async (req, res) => res.json({ ok: true, cart: await clearCart(uid(req)) }));
// Group order share link (owner only)
cartRouter.post('/share', async (req, res) => res.json({ ok: true, share: await createShare(uid(req)) }));
cartRouter.delete('/share', async (req, res) => res.json(await revokeShare(uid(req))));

/** Friends joining a shared cart (must be signed in). */
export const groupRouter = Router();
groupRouter.use(requireAuth);
groupRouter.get('/:token', async (req, res) => {
  const q = typeof req.query.query === 'string' ? req.query.query.slice(0, 80) : undefined;
  res.json({ ok: true, group: await getGroup(String(req.params.token), uid(req), q) });
});
groupRouter.post('/:token/items', async (req, res) => {
  const body = parse(z.object({ dishId: z.string().min(3).max(40), quantity: z.number().int().min(1).max(10).default(1) }), req.body);
  res.json({ ok: true, group: await addToGroup(String(req.params.token), uid(req), body) });
});
groupRouter.delete('/:token/items/:dishId', async (req, res) => res.json({ ok: true, group: await removeFromGroup(String(req.params.token), uid(req), String(req.params.dishId)) }));

export const orderRouter = Router();
orderRouter.use(requireAuth);
orderRouter.post('/preview', async (req, res) => {
  const body = parse(z.object({ budget: z.number().min(0).max(100000).optional(), maxEtaMinutes: z.number().int().min(5).max(240).optional() }), req.body ?? {});
  res.json({ preview: await previewOrder(uid(req), body) });
});
orderRouter.post('/', async (req, res) => {
  // Totals are NOT accepted from the client; only the confirmation ID + explicit consent flags.
  const body = parse(z.object({ confirmationId: z.string().min(5).max(60), highValueConfirmed: z.boolean().optional(), acknowledgeUnverifiedAllergens: z.boolean().optional(), paymentMethod: z.enum(PAYMENT_METHODS).optional() }).strict(), req.body);
  res.status(201).json({ ok: true, order: await placeOrder(uid(req), body, 'rest') });
});
orderRouter.get('/', async (req, res) => res.json({ ok: true, orders: await listOrders(uid(req), Number(req.query.limit ?? 20)) }));

// ---- payments (demo mode; see paymentService.ts) — every route is scoped to the authenticated user's order
orderRouter.get('/payments/config', (_req, res) => res.json({ ok: true, ...paymentConfig() }));
orderRouter.post('/:orderId/payment/start', async (req, res) => {
  const body = parse(z.object({ method: z.enum(['phonepe', 'gpay', 'paytm', 'upi_qr']).optional() }), req.body ?? {});
  res.json({ ok: true, payment: await startPayment(uid(req), String(req.params.orderId), body.method) });
});
orderRouter.post('/:orderId/payment/demo-complete', async (req, res) => {
  const body = parse(z.object({ sessionId: z.string().min(8).max(60).optional(), qrPayload: z.string().max(200).optional(), outcome: z.enum(['success', 'failure']) }), req.body);
  const sessionId = body.sessionId ?? (body.qrPayload ? parseDemoQr(body.qrPayload)?.sessionId : undefined);
  if (!sessionId) throw Errors.validation('Not a Twiggy demo payment QR code.');
  if (body.qrPayload && parseDemoQr(body.qrPayload)?.orderId !== req.params.orderId) throw Errors.validation('This QR code belongs to a different order.');
  const o = await completeDemoPayment(uid(req), String(req.params.orderId), sessionId, body.outcome);
  const view = body.outcome === 'success' ? await onPaymentSucceeded(o) : orderView(o);
  if (body.outcome === 'failure') orderEvents.emit('order', { userId: uid(req), order: view, event: 'payment' });
  res.json({ ok: true, order: view });
});
orderRouter.post('/:orderId/payment/cod', async (req, res) => {
  const o = await switchToCod(uid(req), String(req.params.orderId));
  const view = await onPaymentSucceeded(o); // COD: the kitchen can start now
  res.json({ ok: true, order: view });
});

/** Server-sent events: live order status for this user (used by the UI and Genie chat). */
/** Kitchen FIFO queue status (optionally the position of one of the caller's orders). */
orderRouter.get('/kitchen-queue', async (req, res) => {
  const orderId = typeof req.query.orderId === 'string' ? req.query.orderId.slice(0, 40) : undefined;
  if (orderId) await trackOrder(uid(req), orderId); // ownership check
  res.json({ ok: true, queue: kitchenQueueState(orderId) });
});

orderRouter.get('/stream', async (req, res) => {
  const userId = uid(req);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(': connected\n\n');
  const onOrder = (e: { userId: string; order: unknown }) => {
    if (e.userId === userId) res.write(`event: order\ndata: ${JSON.stringify(e.order)}\n\n`);
  };
  orderEvents.on('order', onOrder);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => {
    clearInterval(ping);
    orderEvents.off('order', onOrder);
  });
});
orderRouter.get('/:id', async (req, res) => res.json({ ok: true, order: await trackOrder(uid(req), req.params.id) }));
orderRouter.post('/:id/cancel', async (req, res) => {
  const body = parse(z.object({ reason: z.string().max(200).optional() }), req.body ?? {});
  res.json({ ok: true, order: await cancelOrder(uid(req), req.params.id, body.reason) });
});

/** Persisted in-app notifications of the authenticated user only. */
export const notificationRouter = Router();
notificationRouter.use(requireAuth);
notificationRouter.get('/', async (req, res) => res.json({ ok: true, ...(await listNotifications(uid(req), Number(req.query.limit ?? 50))) }));
notificationRouter.post('/read-all', async (req, res) => {
  await Notification.updateMany({ userId: uid(req), read: false }, { $set: { read: true } });
  res.json({ ok: true, ...(await listNotifications(uid(req))) });
});
notificationRouter.post('/:id/read', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw Errors.notFound('Notification');
  const r = await Notification.updateOne({ _id: req.params.id, userId: uid(req) }, { $set: { read: true } });
  if (!r.matchedCount) throw Errors.notFound('Notification');
  res.json({ ok: true, ...(await listNotifications(uid(req))) });
});
notificationRouter.delete('/', async (req, res) => {
  await Notification.deleteMany({ userId: uid(req) });
  res.json({ ok: true, unread: 0, notifications: [] });
});
