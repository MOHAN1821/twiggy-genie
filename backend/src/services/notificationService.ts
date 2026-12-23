/**
 * In-app notifications built ONLY from real backend events (order lifecycle + payment status changes).
 * Channels: in-app (persisted, with unread count; pushed live over the orders SSE stream). No email / SMS /
 * push channels are configured in this build.
 */
import { Notification } from '../models/Notification.js';
import { orderEvents, type OrderView } from './orderService.js';
import { logger } from '../utils/logger.js';

const STATUS_TEXT: Record<string, [string, string]> = {
  PLACED: ['Order placed', 'We sent your order to {r}.'],
  ACCEPTED: ['Order accepted', '{r} accepted your order.'],
  PREPARING: ['Preparing your food', '{r} started preparing your order.'],
  OUT_FOR_DELIVERY: ['Out for delivery', 'Your order from {r} is on the way.'],
  DELIVERED: ['Delivered', 'Your order from {r} was delivered. Enjoy!'],
  CANCELLED: ['Order cancelled', 'Your order from {r} was cancelled.'],
};
const PAY_TEXT: Record<string, [string, string]> = {
  pending: ['Payment pending', 'Complete the payment for your order from {r}.'],
  paid: ['Payment successful', 'Payment received for your order from {r}.'],
  failed: ['Payment failed', 'The payment for {r} did not go through. Retry or switch to Cash on Delivery.'],
  refunded_demo: ['Refund (demo)', 'Demo payment reversed for your cancelled order — no real money was involved.'],
  refund_pending: ['Refund initiated', 'Waiting for the payment provider to confirm the refund.'],
};

export async function notifyFromOrder(userId: string, o: OrderView) {
  const r = o.restaurant?.name ?? 'the restaurant';
  const link = `/orders/${o.orderId}`;
  const ops: Array<Promise<unknown>> = [];
  const add = (key: string, type: string, [title, body]: [string, string], extra = '') =>
    ops.push(
      Notification.updateOne(
        { userId, key },
        { $setOnInsert: { userId, key, type, title, body: body.replace('{r}', r) + extra, orderId: o.orderId, link, read: false } },
        { upsert: true },
      ),
    );
  // every status the order has actually reached (history), once each
  for (const h of o.statusHistory ?? []) if (STATUS_TEXT[h.status]) add(`${o.orderId}:status:${h.status}`, 'order_status', STATUS_TEXT[h.status], h.status === 'CANCELLED' && o.cancelledReason ? ` (${o.cancelledReason})` : '');
  const ps = o.payment?.status;
  if (ps && PAY_TEXT[ps]) add(`${o.orderId}:pay:${ps}:${ps === 'failed' ? Date.now() : ''}`.replace(/:$/, ''), ps.startsWith('refund') ? 'refund' : 'payment', PAY_TEXT[ps]);
  await Promise.all(ops);
}

let started = false;
export function startNotificationListener() {
  if (started) return;
  started = true;
  orderEvents.on('order', (e: { userId: string; order: OrderView }) => {
    notifyFromOrder(e.userId, e.order).catch((err) => logger.warn({ err }, 'notification write failed'));
  });
}

export async function listNotifications(userId: string, limit = 50) {
  const [items, unread] = await Promise.all([
    Notification.find({ userId }).sort({ createdAt: -1 }).limit(Math.min(limit, 100)).lean(),
    Notification.countDocuments({ userId, read: false }),
  ]);
  return { unread, notifications: items.map((n) => ({ id: String(n._id), type: n.type, title: n.title, body: n.body, orderId: n.orderId, link: n.link, read: n.read, createdAt: n.createdAt })) };
}
