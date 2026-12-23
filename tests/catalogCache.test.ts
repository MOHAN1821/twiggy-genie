import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, auth, evalToken, setupDb, teardownDb } from './helpers.js';
import { __setCatalogTtlForTests, allDishes, cityDishes, invalidateCatalogData, matches, warmCatalog } from '../backend/src/services/catalogCache.js';
import { invalidateCatalogCache } from '../backend/src/services/catalogService.js';
import { Dish } from '../backend/src/models/Dish.js';

beforeAll(async () => {
  await setupDb();
  __setCatalogTtlForTests(60_000); // the production path: cache ON
});
afterAll(async () => {
  __setCatalogTtlForTests(null);
  invalidateCatalogData();
  await teardownDb();
});

describe('in-memory catalogue cache (production path)', () => {
  it('every cached loader works when called repeatedly (regression: a Mongoose Query can only run once)', async () => {
    const w = await warmCatalog();
    expect(w.cities).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++) {
      expect((await allDishes()).length).toBe(w.dishes);
      expect((await cityDishes('hyderabad')).length).toBeGreaterThan(0);
    }
  });

  it('search results with the cache ON equal the database truth; admin-style invalidation refreshes them', async () => {
    const t = await evalToken({ diet: 'veg', allergens: ['peanuts'], city: 'Hyderabad', budget: 800 });
    const a = (await api().get('/api/restaurants?limit=60').set(auth(t))).body;
    const b = (await api().get('/api/restaurants?limit=60').set(auth(t))).body;
    expect(b.restaurants.map((r: any) => r.restaurantId)).toEqual(a.restaurants.map((r: any) => r.restaurantId));
    for (const r of a.restaurants) for (const d of r.matchingDishes) expect(d.diet).toBe('veg');
    // a dish goes out of stock: stale until invalidated, correct right after
    const first = a.restaurants[0].matchingDishes[0];
    await Dish.updateOne({ dishId: first.dishId }, { $set: { inStock: false } });
    invalidateCatalogCache();
    const c = (await api().get('/api/restaurants?limit=60').set(auth(t))).body;
    expect(c.restaurants.flatMap((r: any) => r.matchingDishes.map((d: any) => d.dishId))).not.toContain(first.dishId);
    await Dish.updateOne({ dishId: first.dishId }, { $set: { inStock: true } });
    invalidateCatalogCache();
  });

  it('matcher follows MongoDB semantics for the operators used (missing field vs $nin, arrays, regex)', () => {
    const d = { diet: 'veg', allergens: { dairy: 'contains' }, cuisines: ['North Indian'], nameKey: 'paneer tikka', price: 200 };
    expect(matches(d, { 'allergens.peanuts': { $nin: ['contains', 'may_contain'] } })).toBe(true); // missing field
    expect(matches(d, { 'allergens.dairy': { $nin: ['contains', 'may_contain'] } })).toBe(false);
    expect(matches(d, { cuisines: { $in: ['North Indian'] } })).toBe(true);
    expect(matches(d, { $or: [{ nameKey: { $regex: '\\bpaneer(?:s|es)?\\b' } }, { category: { $regex: 'x', $options: 'i' } }] })).toBe(true);
    expect(matches(d, { price: { $lte: 150 } })).toBe(false);
    expect(() => matches(d, { price: { $where: 'x' } })).toThrow(/unsupported operator/);
  });
});
