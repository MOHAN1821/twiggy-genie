import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, auth, addSyntheticRestaurant, evalToken, findDish, setupDb, teardownDb } from './helpers.js';
import { OrderConfirmation } from '../backend/src/models/OrderConfirmation.js';
import { Order } from '../backend/src/models/Order.js';
import { kitchenQueue, advanceOrder } from '../backend/src/services/orderService.js';

beforeAll(setupDb);
afterAll(teardownDb);

async function cartWith(t: string, filters: Record<string, string | number>, quantity = 1) {
  const { dish, restaurant } = await findDish(t, filters);
  const r = await api().post('/api/cart/items').set(auth(t)).send({ dishId: dish.dishId, quantity, mode: 'set', replaceCart: true });
  expect(r.status).toBe(200);
  return { dish, restaurant, cart: r.body.cart };
}

describe('preview_order / place_order confirmation flow', () => {
  it('happy path: preview -> place -> track -> cart cleared; totals computed server-side', async () => {
    const t = await evalToken({ diet: 'nonveg', city: 'Hyderabad', budget: 1500 });
    const { dish } = await cartWith(t, { query: 'biryani', maxPrice: 400 });
    const pv = await api().post('/api/orders/preview').set(auth(t)).send({});
    expect(pv.status).toBe(200);
    const p = pv.body.preview;
    expect(p.ok).toBe(true);
    expect(p.confirmationId).toMatch(/^cnf_/);
    expect(p.items[0].unitPrice).toBe(dish.price);
    expect(p.pricing.total).toBeCloseTo(p.pricing.subtotal + p.pricing.gst + p.pricing.deliveryFee + p.pricing.platformFee + p.pricing.packagingFee, 2);
    // client cannot inject totals
    const sneaky = await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId, total: 1 });
    expect(sneaky.status).toBe(400);
    const placed = await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId });
    expect(placed.status).toBe(201);
    expect(placed.body.order.status).toBe('PLACED');
    expect(placed.body.order.pricing.total).toBe(p.pricing.total);
    expect((await api().get('/api/cart').set(auth(t))).body.cart.items).toHaveLength(0);
    const again = await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('CONFIRMATION_ALREADY_USED');
    const tr = await api().get(`/api/orders/${placed.body.order.orderId}`).set(auth(t));
    expect(tr.body.order.orderId).toBe(placed.body.order.orderId);
  });

  it('rejects unknown, expired, other-user and modified-cart confirmations', async () => {
    const t = await evalToken({ diet: 'nonveg', city: 'Mumbai', budget: 2000 });
    const other = await evalToken({ diet: 'nonveg', city: 'Mumbai', budget: 2000 });
    expect((await api().post('/api/orders').set(auth(t)).send({ confirmationId: 'cnf_doesnotexist' })).body.error.code).toBe('CONFIRMATION_NOT_FOUND');

    const { dish } = await cartWith(t, { maxPrice: 300 });
    const p1 = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    // another user cannot use it (and cannot learn it exists)
    const stolen = await api().post('/api/orders').set(auth(other)).send({ confirmationId: p1.confirmationId });
    expect(stolen.status).toBe(404);
    expect(stolen.body.error.code).toBe('CONFIRMATION_NOT_FOUND');
    // modify cart after preview
    await api().post('/api/cart/items').set(auth(t)).send({ dishId: dish.dishId, quantity: 2, mode: 'set' });
    const mod = await api().post('/api/orders').set(auth(t)).send({ confirmationId: p1.confirmationId });
    expect(mod.status).toBe(409);
    expect(mod.body.error.code).toBe('CART_MODIFIED');
    expect((await OrderConfirmation.findOne({ confirmationId: p1.confirmationId }).lean())!.status).toBe('invalidated');
    // expired
    const p2 = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    await OrderConfirmation.updateOne({ confirmationId: p2.confirmationId }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const exp = await api().post('/api/orders').set(auth(t)).send({ confirmationId: p2.confirmationId });
    expect(exp.status).toBe(410);
    expect(exp.body.error.code).toBe('CONFIRMATION_EXPIRED');
    expect(await Order.countDocuments({ confirmationId: { $in: [p1.confirmationId, p2.confirmationId] } })).toBe(0);
  });

  it('budget includes fees; high-value orders need explicit extra confirmation', async () => {
    const t = await evalToken({ diet: 'nonveg', city: 'Mumbai', budget: 100 });
    await cartWith(t, { minPrice: 90, maxPrice: 150 });
    const p = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    expect(p.ok).toBe(false);
    expect(p.confirmationId).toBeNull();
    expect(p.violations.map((v: any) => v.code)).toContain('BUDGET_EXCEEDED');

    const { dish } = await findDish(t, { minPrice: 300, maxPrice: 600 });
    await api().post('/api/cart/items').set(auth(t)).send({ dishId: dish.dishId, quantity: 8, mode: 'set', replaceCart: true });
    const hv = (await api().post('/api/orders/preview').set(auth(t)).send({ budget: 10000 })).body.preview;
    expect(hv.ok).toBe(true);
    expect(hv.pricing.total).toBeGreaterThan(2000);
    expect(hv.requiresHighValueConfirmation).toBe(true);
    const no = await api().post('/api/orders').set(auth(t)).send({ confirmationId: hv.confirmationId });
    expect(no.body.error.code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    const yes = await api().post('/api/orders').set(auth(t)).send({ confirmationId: hv.confirmationId, highValueConfirmed: true });
    expect(yes.status).toBe(201);
  });

  it('allergen-unverified dishes need acknowledgement; declared allergens are rejected at add_to_cart', async () => {
    const t = await evalToken({ diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', budget: 1000 });
    await cartWith(t, { maxPrice: 300 });
    const p = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    expect(p.ok).toBe(true);
    expect(p.requiresAllergenAcknowledgement).toBe(true);
    expect((await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId })).body.error.code).toBe('ALLERGEN_ACKNOWLEDGEMENT_REQUIRED');
    expect((await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId, acknowledgeUnverifiedAllergens: true })).status).toBe(201);

    await addSyntheticRestaurant({ id: 'rst_test_nuts', name: 'Synthetic Nut House', city: 'Bengaluru', dishes: [{ id: 'dsh_test_chikki', name: 'Peanut Chikki', price: 60, category: 'Sweets' }] });
    const bad = await api().post('/api/cart/items').set(auth(t)).send({ dishId: 'dsh_test_chikki', quantity: 1, replaceCart: true });
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('ALLERGEN_VIOLATION');
  });

  it('diet violations, closed restaurants, out-of-stock and profile changes are re-validated', async () => {
    const t = await evalToken({ diet: 'veg', city: 'New Delhi', budget: 1000 });
    await addSyntheticRestaurant({ id: 'rst_test_open', name: 'Synthetic Open Kitchen', dishes: [{ id: 'dsh_test_dal', name: 'Dal Tadka', price: 150 }, { id: 'dsh_test_chk', name: 'Chicken Curry', price: 250 }, { id: 'dsh_test_oos', name: 'Veg Pulao Special', price: 180, inStock: false }] });
    await addSyntheticRestaurant({ id: 'rst_test_closed', name: 'Synthetic Closed Kitchen', isOpen: false, dishes: [{ id: 'dsh_test_closed', name: 'Paneer Butter Masala', price: 200 }] });
    expect((await api().post('/api/cart/items').set(auth(t)).send({ dishId: 'dsh_test_chk', quantity: 1 })).body.error.code).toBe('DIET_VIOLATION');
    expect((await api().post('/api/cart/items').set(auth(t)).send({ dishId: 'dsh_test_oos', quantity: 1 })).body.error.code).toBe('OUT_OF_STOCK');
    expect((await api().post('/api/cart/items').set(auth(t)).send({ dishId: 'dsh_test_closed', quantity: 1 })).body.error.code).toBe('RESTAURANT_CLOSED');
    expect((await api().get('/api/restaurants').set(auth(t))).body.restaurants.map((r: any) => r.restaurantId)).not.toContain('rst_test_closed');

    // closes AFTER preview -> place_order re-validation fails
    await api().post('/api/cart/items').set(auth(t)).send({ dishId: 'dsh_test_dal', quantity: 1 });
    const p = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    expect(p.ok).toBe(true);
    const adm = await api().patch('/api/admin/restaurants/rst_test_open').set('x-admin-key', 'test-admin-key').send({ isOpen: false });
    expect(adm.status).toBe(200);
    const fail = await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId });
    expect(fail.body.error.code).toBe('RESTAURANT_CLOSED');
    await api().patch('/api/admin/restaurants/rst_test_open').set('x-admin-key', 'test-admin-key').send({ isOpen: true });
    expect((await api().patch('/api/admin/restaurants/rst_test_open').set('x-admin-key', 'nope').send({ isOpen: true })).status).toBe(403);

    // profile gains an allergen after preview -> re-validation catches it
    const p2 = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    await api().patch('/api/profile').set(auth(t)).send({ allergens: ['peanuts'] });
    const f2 = await api().post('/api/orders').set(auth(t)).send({ confirmationId: p2.confirmationId });
    expect(f2.status).toBe(409);
    expect(f2.body.error.code).toBe('PROFILE_CHANGED');
  });
});

describe('order lifecycle & cancellation', () => {
  it('simulator advances PLACED -> … -> DELIVERED; cancel only while PLACED/ACCEPTED', async () => {
    const t = await evalToken({ diet: 'nonveg', city: 'Hyderabad', budget: 1500 });
    await cartWith(t, { maxPrice: 300 });
    const p = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    const o1 = (await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId })).body.order;
    const c = await api().post(`/api/orders/${o1.orderId}/cancel`).set(auth(t)).send({ reason: 'changed my mind' });
    expect(c.body.order.status).toBe('CANCELLED');
    expect((await api().post(`/api/orders/${o1.orderId}/cancel`).set(auth(t)).send({})).body.error.code).toBe('CANCELLATION_NOT_ALLOWED');

    await cartWith(t, { maxPrice: 300 });
    const p2 = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    const o2 = (await api().post('/api/orders').set(auth(t)).send({ confirmationId: p2.confirmationId })).body.order;
    await kitchenQueue.idle(); // the FIFO kitchen worker accepts it first
    const doc = await Order.findOne({ orderId: o2.orderId }).lean();
    expect(doc!.status).toBe('ACCEPTED');
    expect(doc!.queue?.state).toBe('accepted');
    const preparing = await advanceOrder(doc, new Date(new Date(doc!.schedule.PREPARING).getTime() + 1));
    expect(preparing.status).toBe('PREPARING');
    expect((await api().post(`/api/orders/${o2.orderId}/cancel`).set(auth(t)).send({})).body.error.code).toBe('CANCELLATION_NOT_ALLOWED');
    const delivered = await advanceOrder(preparing, new Date(new Date(doc!.schedule.DELIVERED).getTime() + 1));
    expect(delivered.status).toBe('DELIVERED');
    expect(delivered.statusHistory.map((h: any) => h.status)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
  });

  it('orders and carts are isolated per user', async () => {
    const a = await evalToken({ diet: 'nonveg', city: 'Mumbai', budget: 1500 });
    const b = await evalToken({ diet: 'nonveg', city: 'Mumbai', budget: 1500 });
    await cartWith(a, { maxPrice: 300 });
    const p = (await api().post('/api/orders/preview').set(auth(a)).send({})).body.preview;
    const o = (await api().post('/api/orders').set(auth(a)).send({ confirmationId: p.confirmationId })).body.order;
    expect((await api().get(`/api/orders/${o.orderId}`).set(auth(b))).status).toBe(404);
    expect((await api().post(`/api/orders/${o.orderId}/cancel`).set(auth(b)).send({})).status).toBe(404);
    expect((await api().get('/api/orders').set(auth(b))).body.orders).toHaveLength(0);
    expect((await api().get('/api/cart').set(auth(b))).body.cart.items).toHaveLength(0);
  });
});
