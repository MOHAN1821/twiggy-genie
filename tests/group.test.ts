import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, auth, evalToken, setupDb, teardownDb } from './helpers.js';
import { Dish } from '../backend/src/models/Dish.js';
import { selectChallengeSubset } from '../scripts/import-dataset.js';

beforeAll(setupDb);
afterAll(teardownDb);

describe('group orders (shared link)', () => {
  it('friends add to the owner’s cart; owner guardrails, restaurant lock, removal rights, revocation', async () => {
    const owner = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1500 });
    const friend = await evalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 1500 });

    // owner starts a cart
    const s = (await api().get('/api/restaurants?query=paneer').set(auth(owner))).body;
    const rest = s.restaurants[0];
    await api().post('/api/cart/items').set(auth(owner)).send({ dishId: rest.matchingDishes[0].dishId, quantity: 1 });
    const share = await api().post('/api/cart/share').set(auth(owner));
    expect(share.status).toBe(200);
    const token = share.body.share.token;
    expect(token).toMatch(/^[A-Za-z0-9_-]{20,}$/);

    expect((await api().get(`/api/group/${token}`)).status).toBe(401);
    expect((await api().get('/api/group/not-a-real-token-123456').set(auth(friend))).status).toBe(404);

    const g = (await api().get(`/api/group/${token}`).set(auth(friend))).body.group;
    expect(g.isOwner).toBe(false);
    expect(g.restaurant.restaurantId).toBe(rest.restaurantId);
    expect(g.dishes.every((d: any) => d.diet === 'veg')).toBe(true); // owner is veg → only veg offered

    // friend adds a veg dish → lands in the owner's cart, attributed
    const vegPick = g.dishes.find((d: any) => d.dishId !== rest.matchingDishes[0].dishId);
    const add = await api().post(`/api/group/${token}/items`).set(auth(friend)).send({ dishId: vegPick.dishId });
    expect(add.status).toBe(200);
    const ownerCart = (await api().get('/api/cart').set(auth(owner))).body.cart;
    expect(ownerCart.items.find((i: any) => i.dishId === vegPick.dishId).addedBy).toBe('Evaluation');
    expect(ownerCart.groupShare.token).toBe(token);

    // owner's diet is enforced on friend additions (owner places the order)
    const nonveg = await Dish.findOne({ restaurantId: rest.restaurantId, diet: 'nonveg' }).lean();
    if (nonveg) {
      const bad = await api().post(`/api/group/${token}/items`).set(auth(friend)).send({ dishId: nonveg.dishId });
      expect(bad.status).toBe(422);
    }
    // only the same restaurant
    const other = await Dish.findOne({ restaurantId: { $ne: rest.restaurantId }, cityKey: 'bengaluru', diet: 'veg' }).lean();
    const wrong = await api().post(`/api/group/${token}/items`).set(auth(friend)).send({ dishId: other!.dishId });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.code).toBe('WRONG_RESTAURANT');

    // friend can't remove the owner's line, can remove their own
    expect((await api().delete(`/api/group/${token}/items/${rest.matchingDishes[0].dishId}`).set(auth(friend))).status).toBe(403);
    expect((await api().delete(`/api/group/${token}/items/${vegPick.dishId}`).set(auth(friend))).status).toBe(200);

    // a friend's change invalidates an earlier confirmation id
    const prev = (await api().post('/api/orders/preview').set(auth(owner)).send({})).body.preview;
    await api().post(`/api/group/${token}/items`).set(auth(friend)).send({ dishId: vegPick.dishId });
    const place = await api().post('/api/orders').set(auth(owner)).send({ confirmationId: prev.confirmationId });
    expect(place.status).toBeGreaterThanOrEqual(400);

    // friends can't preview/place the owner's order: their own cart is separate
    expect((await api().get('/api/cart').set(auth(friend))).body.cart.items).toHaveLength(0);

    await api().delete('/api/cart/share').set(auth(owner));
    expect((await api().get(`/api/group/${token}`).set(auth(friend))).status).toBe(404);
  });

  it('cannot share an empty cart', async () => {
    const t = await evalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    expect((await api().post('/api/cart/share').set(auth(t))).status).toBe(422);
  });
});

describe('challenge profile selection', () => {
  it('picks the cities with most full-menu restaurants, real records only', () => {
    const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/real-sample.json'), 'utf8'));
    const { restaurants, dishes } = selectChallengeSubset(fx.restaurants, fx.dishes, 12, 120);
    expect(restaurants.length).toBeLessThanOrEqual(12);
    expect(new Set(restaurants.map((r: any) => r.city)).size).toBeLessThanOrEqual(6);
    const ids = new Set(fx.dishes.map((d: any) => d.dishId));
    expect(dishes.every((d: any) => ids.has(d.dishId))).toBe(true);
    const restIds = new Set(restaurants.map((r: any) => r.restaurantId));
    expect(dishes.every((d: any) => restIds.has(d.restaurantId))).toBe(true);
    const sel = selectChallengeSubset(fx.restaurants, fx.dishes, 4, 40, ['Mumbai']);
    expect(sel.restaurants.every((r: any) => r.city === 'Mumbai')).toBe(true);
  });
});
