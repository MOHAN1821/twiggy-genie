/**
 * Payments for Twiggy orders.
 *
 * There is NO live payment gateway in this build. Two honest modes:
 *  - Cash on Delivery (always available): payment status `cod_due`; nothing is collected online.
 *  - DEMO mode (PAYMENT_DEMO_MODE, default on outside production): PhonePe / Google Pay / Paytm / UPI QR are
 *    simulated. The QR payload is NOT a UPI link (it can't move money). The server alone changes payment
 *    status, only for a pending session owned by the same user and order. No UPI PIN/OTP/bank data is ever
 *    requested or stored. Refunds after cancelling a demo-paid order are marked `refunded_demo`.
 *
 * Prepaid orders wait at PLACED until paid (the kitchen simulator doesn't start), and are cancelled if not
 * paid within PAYMENT_TIMEOUT_MINUTES.
 */
import crypto from 'node:crypto';
import { env } from '../config/env.js';
import { Order, PAYMENT_METHODS, type PaymentMethod } from '../models/Order.js';
import { AppError, Errors } from '../utils/errors.js';

export const PREPAID: PaymentMethod[] = ['phonepe', 'gpay', 'paytm', 'upi_qr'];
export const demoPayments = () => env.PAYMENT_DEMO_MODE ?? env.NODE_ENV !== 'production';

export function paymentConfig() {
  const demo = demoPayments();
  return {
    mode: demo ? ('demo' as const) : ('cod_only' as const),
    liveGateway: false,
    methods: [
      { id: 'cod', label: 'Cash on Delivery', available: true },
      ...[
        { id: 'phonepe', label: 'PhonePe' },
        { id: 'gpay', label: 'Google Pay' },
        { id: 'paytm', label: 'Paytm' },
        { id: 'upi_qr', label: 'UPI QR' },
      ].map((m) => ({ ...m, available: demo, simulated: true })),
    ],
    notice: demo ? 'DEMO PAYMENT MODE — online payments are simulated. No real money is transferred.' : 'Online payment is not configured. Only Cash on Delivery is available.',
  };
}

/** Payment record for a newly placed order. */
export function initialPayment(method: PaymentMethod | undefined) {
  const m: PaymentMethod = method ?? 'cod';
  if (!PAYMENT_METHODS.includes(m)) throw Errors.validation('Unknown payment method');
  if (m === 'cod') return { method: m, status: 'cod_due', mode: 'cod', attempts: 0, updatedAt: new Date(), note: 'Pay the delivery partner in cash or UPI on delivery.' };
  if (!demoPayments()) throw new AppError('PAYMENT_UNAVAILABLE', 'Online payment is not configured. Choose Cash on Delivery.', 422);
  return { method: m, status: 'pending', mode: 'demo', attempts: 0, updatedAt: new Date(), note: 'Simulated payment (demo mode).' };
}

export const awaitingPayment = (o: any) => o?.payment && PREPAID.includes(o.payment.method) && o.payment.status !== 'paid';

const DEMO_PREFIX = 'TWIGGY-DEMO-PAYMENT';

/** Start (or restart after failure) a demo payment session for one of the user's unpaid prepaid orders. */
export async function startPayment(userId: string, orderId: string, method?: PaymentMethod) {
  const o = await Order.findOne({ orderId, userId });
  if (!o) throw Errors.notFound('Order');
  if (o.status === 'CANCELLED') throw Errors.conflict('ORDER_CANCELLED', 'This order was cancelled.');
  const p: any = o.payment ?? {};
  if (p.status === 'paid') throw Errors.conflict('ALREADY_PAID', 'This order is already paid.');
  const m = method ?? p.method;
  if (!m || !PREPAID.includes(m)) throw Errors.validation('Choose PhonePe, Google Pay, Paytm or UPI QR to pay online.');
  if (!demoPayments()) throw new AppError('PAYMENT_UNAVAILABLE', 'Online payment is not configured. Choose Cash on Delivery.', 422);
  const sessionId = `dps_${crypto.randomBytes(12).toString('base64url')}`;
  o.payment = { ...p, method: m, status: 'pending', mode: 'demo', sessionId, attempts: (p.attempts ?? 0) + 1, updatedAt: new Date(), note: 'Simulated payment (demo mode).' } as any;
  await o.save();
  const amount = (o.pricing as any).total as number;
  return {
    orderId,
    method: m,
    mode: 'demo' as const,
    amount,
    sessionId,
    // Deliberately NOT a upi:// URI: scanning it with a real UPI app cannot pay anyone.
    qrPayload: `${DEMO_PREFIX}:${sessionId}:${orderId}:${amount.toFixed(2)}`,
    notice: 'DEMO PAYMENT — simulated. No real money is transferred. Never enter a UPI PIN here.',
    expiresInMinutes: env.PAYMENT_TIMEOUT_MINUTES,
  };
}

export function parseDemoQr(payload: string) {
  const m = new RegExp(`^${DEMO_PREFIX}:(dps_[A-Za-z0-9_-]+):(ord_[A-Za-z0-9_-]+):(\\d+(?:\\.\\d+)?)$`).exec(payload.trim());
  return m ? { sessionId: m[1], orderId: m[2], amount: Number(m[3]) } : null;
}

/**
 * Complete a DEMO payment. Server-side checks: demo mode on, order belongs to the user, session matches the
 * current pending session, order not cancelled. Success records a DEMO reference; failure keeps the order
 * waiting (retry or switch to COD).
 */
export async function completeDemoPayment(userId: string, orderId: string, sessionId: string, outcome: 'success' | 'failure') {
  if (!demoPayments()) throw new AppError('PAYMENT_UNAVAILABLE', 'Demo payments are disabled.', 403);
  const o = await Order.findOne({ orderId, userId }).lean();
  if (!o) throw Errors.notFound('Order');
  const p: any = o.payment;
  if (!p || p.sessionId !== sessionId) throw Errors.conflict('PAYMENT_SESSION_INVALID', 'This payment session is not valid any more. Start the payment again.');
  if (p.status === 'paid') throw Errors.conflict('ALREADY_PAID', 'This order is already paid.');
  if (o.status === 'CANCELLED') throw Errors.conflict('ORDER_CANCELLED', 'This order was cancelled.');
  const now = new Date();
  const set: Record<string, unknown> =
    outcome === 'success'
      ? { 'payment.status': 'paid', 'payment.reference': `DEMO-${crypto.randomBytes(5).toString('hex').toUpperCase()}`, 'payment.paidAt': now, 'payment.updatedAt': now, 'payment.note': 'Simulated payment — no real money moved.' }
      : { 'payment.status': 'failed', 'payment.updatedAt': now, 'payment.note': 'Simulated payment failure. Retry or switch to Cash on Delivery.' };
  // atomic: only the current pending session can change the status
  const res = await Order.findOneAndUpdate({ orderId, userId, 'payment.sessionId': sessionId, 'payment.status': 'pending', status: { $ne: 'CANCELLED' } }, { $set: set }, { returnDocument: 'after' }).lean();
  if (!res) throw Errors.conflict('PAYMENT_SESSION_INVALID', 'This payment session is not pending any more.');
  return res;
}

/** Switch an unpaid prepaid order to Cash on Delivery. */
export async function switchToCod(userId: string, orderId: string) {
  const res = await Order.findOneAndUpdate(
    { orderId, userId, status: { $ne: 'CANCELLED' }, 'payment.status': { $in: ['pending', 'failed'] } },
    { $set: { payment: { method: 'cod', status: 'cod_due', mode: 'cod', attempts: 0, updatedAt: new Date(), note: 'Switched to Cash on Delivery.' } } },
    { returnDocument: 'after' },
  ).lean();
  if (!res) throw Errors.conflict('PAYMENT_STATE', 'Only unpaid online orders can switch to Cash on Delivery.');
  return res;
}

/** What happens to the payment when an order is cancelled — never claims a real refund. */
export function paymentAfterCancel(p: any) {
  if (!p) return null;
  if (p.status === 'paid') return { ...p, status: p.mode === 'demo' ? 'refunded_demo' : 'refund_pending', updatedAt: new Date(), note: p.mode === 'demo' ? 'Demo refund — no real money was involved.' : 'Refund initiated; awaiting confirmation from the payment provider.' };
  return { ...p, status: 'not_required', updatedAt: new Date(), note: 'Nothing was charged.' };
}
