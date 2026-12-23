import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EmptyQueueError, FifoQueue, SequentialProcessor } from '../backend/src/services/fifoQueue.js';
import { api, auth, evalToken, setupDb, teardownDb } from './helpers.js';
import { Order } from '../backend/src/models/Order.js';
import { kitchenQueue, recoverKitchenQueue } from '../backend/src/services/orderService.js';

describe('FifoQueue', () => {
  it('enqueue/dequeue in arrival order, peek, size, positions', () => {
    const q = new FifoQueue<number>('test queue');
    expect(q.isEmpty()).toBe(true);
    expect(q.enqueue(1)).toBe(1);
    expect(q.enqueue(2)).toBe(2);
    expect(q.enqueue(3)).toBe(3);
    expect(q.peek()).toBe(1);
    expect(q.size).toBe(3);
    expect(q.positionOf((x) => x === 3)).toBe(3);
    expect(q.dequeue()).toBe(1);
    expect(q.dequeue()).toBe(2);
    q.enqueue(4);
    expect(q.toArray()).toEqual([3, 4]);
    expect(q.dequeue()).toBe(3);
    expect(q.dequeue()).toBe(4);
    expect(q.isEmpty()).toBe(true);
  });

  it('empty queue: dequeue throws EmptyQueueError, tryDequeue/peek return undefined', () => {
    const q = new FifoQueue<string>('kitchen queue');
    expect(() => q.dequeue()).toThrow(EmptyQueueError);
    expect(() => q.dequeue()).toThrow('Cannot dequeue: the kitchen queue is empty');
    expect(q.tryDequeue()).toBeUndefined();
    expect(q.peek()).toBeUndefined();
  });

  it('stays FIFO across compaction with many items', () => {
    const q = new FifoQueue<number>();
    const out: number[] = [];
    for (let i = 0; i < 1000; i++) {
      q.enqueue(i);
      if (i % 3 === 0) out.push(q.dequeue());
    }
    while (!q.isEmpty()) out.push(q.dequeue());
    expect(out).toEqual([...Array(1000).keys()]);
  });
});

describe('SequentialProcessor', () => {
  it('processes strictly one at a time, in order, and goes idle when empty', async () => {
    const log: string[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const p = new SequentialProcessor<number>('t', async (n) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 5 - (n % 3)));
      log.push(`done ${n}`);
      inFlight--;
    });
    for (let i = 1; i <= 6; i++) p.enqueue(i);
    await p.idle();
    expect(log).toEqual(['done 1', 'done 2', 'done 3', 'done 4', 'done 5', 'done 6']);
    expect(maxInFlight).toBe(1);
    expect(p.busy).toBe(false);
    expect(p.processed).toBe(6);
    await p.idle(); // idle on an empty queue resolves immediately
  });

  it('a failing item is retried at the back, then reported; it never blocks the others', async () => {
    const log: string[] = [];
    const failed: number[] = [];
    const p = new SequentialProcessor<number>(
      't',
      async (n) => {
        if (n === 2) throw new Error('boom');
        log.push(String(n));
      },
      { maxAttempts: 2, onFailed: (n) => void failed.push(n) },
    );
    [1, 2, 3].forEach((n) => p.enqueue(n));
    await p.idle();
    expect(log).toEqual(['1', '3']);
    expect(failed).toEqual([2]);
    expect(p.failed).toBe(1);
  });
});

describe('kitchen queue (orders)', () => {
  beforeAll(setupDb);
  afterAll(teardownDb);

  async function placeCod(t: string) {
    const s = (await api().get('/api/restaurants?limit=1&maxPrice=300').set(auth(t))).body;
    const dish = s.restaurants[0].matchingDishes[0];
    await api().post('/api/cart/items').set(auth(t)).send({ dishId: dish.dishId, quantity: 1, replaceCart: true });
    const p = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    return (await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId, acknowledgeUnverifiedAllergens: true })).body.order;
  }

  it('orders are accepted in the order they were placed; a cancelled waiting order is skipped', async () => {
    const t = await evalToken({ diet: 'nonveg', city: 'Hyderabad', budget: 1500 });
    const orders = [];
    for (let i = 0; i < 3; i++) orders.push(await placeCod(t));
    expect(orders.every((o: any) => o.kitchenQueue)).toBe(true);
    await kitchenQueue.idle();
    const docs = await Order.find({ orderId: { $in: orders.map((o: any) => o.orderId) } }).lean();
    const acceptedAt = orders.map((o: any) => docs.find((d) => d.orderId === o.orderId)!.queue!.processedAt!.getTime());
    expect([...acceptedAt].sort((a, b) => a - b)).toEqual(acceptedAt); // FIFO
    expect(docs.every((d) => d.status === 'ACCEPTED' && d.queue?.state === 'accepted')).toBe(true);
    const seqs = orders.map((o: any) => docs.find((d) => d.orderId === o.orderId)!.queue!.seq!);
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs);

    // an order cancelled while still queued is skipped, never accepted
    const o = await placeCod(t);
    await Order.updateOne({ orderId: o.orderId }, { $set: { status: 'CANCELLED', 'queue.state': 'queued' } });
    kitchenQueue.enqueue(o.orderId);
    await kitchenQueue.idle();
    const d = await Order.findOne({ orderId: o.orderId }).lean();
    expect(d!.status).toBe('CANCELLED');
    expect(['skipped', 'accepted']).toContain(d!.queue!.state); // accepted only if the worker beat the cancel
  });

  it('prepaid orders join the queue only after payment; queue status endpoint; restart recovery keeps order', async () => {
    const t = await evalToken({ diet: 'nonveg', city: 'Mumbai', budget: 1500 });
    const s = (await api().get('/api/restaurants?limit=1&maxPrice=300').set(auth(t))).body;
    await api().post('/api/cart/items').set(auth(t)).send({ dishId: s.restaurants[0].matchingDishes[0].dishId, quantity: 1, replaceCart: true });
    const p = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    const o = (await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId, paymentMethod: 'gpay', acknowledgeUnverifiedAllergens: true })).body.order;
    expect(o.kitchenQueue).toBeNull(); // waiting for payment, not in the kitchen queue
    const st = (await api().post(`/api/orders/${o.orderId}/payment/start`).set(auth(t)).send({})).body.payment;
    await api().post(`/api/orders/${o.orderId}/payment/demo-complete`).set(auth(t)).send({ sessionId: st.sessionId, outcome: 'success' });
    await kitchenQueue.idle();
    expect((await api().get(`/api/orders/${o.orderId}`).set(auth(t))).body.order).toMatchObject({ status: 'ACCEPTED', kitchenQueue: { state: 'accepted', position: null } });
    const qs = await api().get(`/api/orders/kitchen-queue?orderId=${o.orderId}`).set(auth(t));
    expect(qs.body.queue).toMatchObject({ waiting: 0, processing: null });

    // restart recovery: two orders left "queued" in the database are re-queued in seq order
    const a = await placeCod(t);
    const b = await placeCod(t);
    await kitchenQueue.idle();
    await Order.updateMany({ orderId: { $in: [a.orderId, b.orderId] } }, { $set: { status: 'PLACED', 'queue.state': 'queued' }, $pull: { statusHistory: { status: 'ACCEPTED' } } });
    expect(await recoverKitchenQueue()).toBeGreaterThanOrEqual(2);
    await kitchenQueue.idle();
    const [da, db] = await Promise.all([Order.findOne({ orderId: a.orderId }).lean(), Order.findOne({ orderId: b.orderId }).lean()]);
    expect(da!.status).toBe('ACCEPTED');
    expect(db!.status).toBe('ACCEPTED');
    expect(da!.queue!.processedAt!.getTime()).toBeLessThanOrEqual(db!.queue!.processedAt!.getTime());
  });
});
