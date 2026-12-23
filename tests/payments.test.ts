import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, auth, evalToken, setupDb, teardownDb } from './helpers.js';
import { Order } from '../backend/src/models/Order.js';
import { advanceOrder, expireUnpaidOrders, kitchenQueue } from '../backend/src/services/orderService.js';

beforeAll(setupDb);
afterAll(teardownDb);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function placed(t: string, paymentMethod?: string) {
  const s = (await api().get('/api/restaurants').set(auth(t))).body;
  await api().post('/api/cart/items').set(auth(t)).send({ dishId: s.restaurants[0].matchingDishes[0].dishId, quantity: 1, replaceCart: true });
  const pv = (await api().post('/api/orders/preview').set(auth(t)).send({ budget: 5000 })).body.preview;
  return api().post('/api/orders').set(auth(t)).send({ confirmationId: pv.confirmationId, highValueConfirmed: true, acknowledgeUnverifiedAllergens: true, ...(paymentMethod ? { paymentMethod } : {}) });
}

describe('payments (DEMO mode — simulated, no real money)', () => {
  it('config is honest about the mode', async () => {
    const t = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const c = (await api().get('/api/orders/payments/config').set(auth(t))).body;
    expect(c).toMatchObject({ mode: 'demo', liveGateway: false });
    expect(c.notice).toMatch(/simulated.*No real money/i);
    expect(c.methods.map((m: any) => m.id)).toEqual(['cod', 'phonepe', 'gpay', 'paytm', 'upi_qr']);
  });

  it('COD by default (MCP/Genie contract unchanged); unknown methods rejected', async () => {
    const t = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const o = await placed(t);
    expect(o.status).toBe(201);
    expect(o.body.order.payment).toMatchObject({ method: 'cod', status: 'cod_due' });
    expect((await placed(t, 'card')).status).toBe(400);
  });

  it('prepaid: waits at PLACED until paid; failure → retry; stale session rejected; success via scanned QR; kitchen starts after payment', async () => {
    const t = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const other = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const o = (await placed(t, 'gpay')).body.order;
    expect(o.payment).toMatchObject({ method: 'gpay', status: 'pending', mode: 'demo' });
    // even long after the planned schedule, an unpaid order does not progress
    const doc = await Order.findOne({ orderId: o.orderId }).lean();
    expect((await advanceOrder(doc, new Date(Date.now() + 10 * 3600_000))).status).toBe('PLACED');

    expect((await api().post(`/api/orders/${o.orderId}/payment/start`).set(auth(other)).send({})).status).toBe(404); // isolation
    const s1 = (await api().post(`/api/orders/${o.orderId}/payment/start`).set(auth(t)).send({})).body.payment;
    expect(s1.qrPayload).toMatch(/^TWIGGY-DEMO-PAYMENT:/);
    expect(s1.qrPayload).not.toMatch(/upi:\/\//); // can never trigger a real UPI transfer
    expect(s1.amount).toBe(o.pricing.total);
    const f = await api().post(`/api/orders/${o.orderId}/payment/demo-complete`).set(auth(t)).send({ sessionId: s1.sessionId, outcome: 'failure' });
    expect(f.body.order.payment.status).toBe('failed');

    const s2 = (await api().post(`/api/orders/${o.orderId}/payment/start`).set(auth(t)).send({ method: 'phonepe' })).body.payment;
    expect((await api().post(`/api/orders/${o.orderId}/payment/demo-complete`).set(auth(t)).send({ sessionId: s1.sessionId, outcome: 'success' })).status).toBe(409); // old session
    expect((await api().post(`/api/orders/${o.orderId}/payment/demo-complete`).set(auth(other)).send({ sessionId: s2.sessionId, outcome: 'success' })).status).toBe(404);
    const ok = await api().post(`/api/orders/${o.orderId}/payment/demo-complete`).set(auth(t)).send({ qrPayload: s2.qrPayload, outcome: 'success' });
    expect(ok.body.order.payment).toMatchObject({ method: 'phonepe', status: 'paid', mode: 'demo' });
    expect(ok.body.order.payment.reference).toMatch(/^DEMO-/);
    expect((await api().post(`/api/orders/${o.orderId}/payment/demo-complete`).set(auth(t)).send({ sessionId: s2.sessionId, outcome: 'success' })).status).toBe(409); // no double pay
    await kitchenQueue.idle(); // after payment the order joins the FIFO kitchen queue and is accepted
    const paid = await Order.findOne({ orderId: o.orderId }).lean();
    expect(paid!.status).toBe('ACCEPTED');
    expect((await advanceOrder(paid, new Date(Date.now() + 10 * 3600_000))).status).toBe('DELIVERED');
  });

  it('cancellation: demo-paid → refunded_demo (never a claimed real refund); COD → not_required; switch to COD', async () => {
    const t = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const a = (await placed(t, 'paytm')).body.order;
    const s = (await api().post(`/api/orders/${a.orderId}/payment/start`).set(auth(t)).send({})).body.payment;
    await api().post(`/api/orders/${a.orderId}/payment/demo-complete`).set(auth(t)).send({ sessionId: s.sessionId, outcome: 'success' });
    const c = (await api().post(`/api/orders/${a.orderId}/cancel`).set(auth(t)).send({})).body.order;
    expect(c.payment).toMatchObject({ status: 'refunded_demo' });
    expect(c.payment.note).toMatch(/no real money/i);
    const b = (await placed(t)).body.order;
    expect((await api().post(`/api/orders/${b.orderId}/cancel`).set(auth(t)).send({})).body.order.payment.status).toBe('not_required');
    const u = (await placed(t, 'upi_qr')).body.order;
    expect((await api().post(`/api/orders/${u.orderId}/payment/cod`).set(auth(t))).body.order.payment).toMatchObject({ method: 'cod', status: 'cod_due' });
  });

  it('unpaid prepaid orders expire and are cancelled', async () => {
    const t = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const o = (await placed(t, 'gpay')).body.order;
    await expireUnpaidOrders(new Date(Date.now() + 16 * 60_000));
    const d = await Order.findOne({ orderId: o.orderId }).lean();
    expect(d!.status).toBe('CANCELLED');
    expect(d!.cancelledReason).toMatch(/Payment not completed/);
  });
});

describe('notifications (persisted, from real order events)', () => {
  it('creates, lists, marks read, clears — per user', async () => {
    const t = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const other = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 5000 });
    const o = (await placed(t, 'gpay')).body.order;
    const s = (await api().post(`/api/orders/${o.orderId}/payment/start`).set(auth(t)).send({})).body.payment;
    await api().post(`/api/orders/${o.orderId}/payment/demo-complete`).set(auth(t)).send({ sessionId: s.sessionId, outcome: 'success' });
    await api().post(`/api/orders/${o.orderId}/cancel`).set(auth(t)).send({});
    await wait(300);
    const n = (await api().get('/api/notifications').set(auth(t))).body;
    const titles = n.notifications.map((x: any) => x.title);
    for (const tt of ['Order placed', 'Payment pending', 'Payment successful', 'Order cancelled', 'Refund (demo)']) expect(titles).toContain(tt);
    expect(new Set(titles).size).toBe(titles.length); // each event once
    expect(n.unread).toBe(titles.length);
    expect(n.notifications[0].link).toBe(`/orders/${o.orderId}`);
    expect((await api().get('/api/notifications').set(auth(other))).body.notifications).toHaveLength(0);
    expect((await api().post(`/api/notifications/${n.notifications[0].id}/read`).set(auth(other))).status).toBe(404);
    expect((await api().post(`/api/notifications/${n.notifications[0].id}/read`).set(auth(t))).body.unread).toBe(titles.length - 1);
    expect((await api().post('/api/notifications/read-all').set(auth(t))).body.unread).toBe(0);
    expect((await api().delete('/api/notifications').set(auth(t))).body.notifications).toEqual([]);
  });
});
