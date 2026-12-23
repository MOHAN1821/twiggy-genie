import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import request from 'supertest';
import { createApp } from '../backend/src/app.js';
import { Restaurant } from '../backend/src/models/Restaurant.js';
import { Dish } from '../backend/src/models/Dish.js';
import { cityKey } from '../backend/src/domain/city.js';
import { invalidateCatalogCache } from '../backend/src/services/catalogService.js';
import { resetVocabularyCache } from '../backend/src/agent/nlu.js';
import { classifyAllergens, classifyCuisines, classifyDiet, classifyJain, classifySpice } from '../backend/src/domain/classify.js';

export const app = createApp();
export const api = () => request(app);

let loaded = false;
export async function setupDb() {
  if (mongoose.connection.readyState !== 1) await mongoose.connect(process.env.MONGODB_URI!);
  if (!loaded) {
    const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/real-sample.json'), 'utf8'));
    await Restaurant.deleteMany({});
    await Dish.deleteMany({});
    await Restaurant.insertMany(fx.restaurants.map((r: any) => ({ ...r, cityKey: cityKey(r.city) })));
    await Dish.insertMany(fx.dishes.map((d: any) => ({ ...d, cityKey: cityKey(d.city), nameKey: d.name.toLowerCase() })));
    await Restaurant.syncIndexes();
    await Dish.syncIndexes();
    loaded = true;
  }
  invalidateCatalogCache();
  resetVocabularyCache();
}

export async function teardownDb() {
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db!.dropDatabase();
    await mongoose.disconnect();
  }
  loaded = false;
}

/** SYNTHETIC fixture (tests only, isolated test DB, clearly marked) for edge cases the real data lacks. */
export async function addSyntheticRestaurant(opts: { id: string; name: string; city?: string; isOpen?: boolean; dishes: Array<{ id: string; name: string; price: number; category?: string; inStock?: boolean }> }) {
  const city = opts.city ?? 'New Delhi';
  await Restaurant.create({
    restaurantId: opts.id, name: opts.name, city, cityKey: cityKey(city), state: 'Test', locality: 'Test Locality', cuisines: [], rating: 4.2, ratingCount: 10,
    dishCount: opts.dishes.length, prepTimeMinutes: 15, isOpen: opts.isOpen ?? true, provenance: { datasetId: 'test-fixture-synthetic', sourceName: 'synthetic test fixture', official: false },
  });
  for (const d of opts.dishes) {
    const diet = classifyDiet(d.name, d.category ?? '');
    const cuisines = classifyCuisines(d.name, d.category ?? '');
    await Dish.create({
      dishId: d.id, restaurantId: opts.id, cityKey: cityKey(city), name: d.name, nameKey: d.name.toLowerCase(), category: d.category ?? 'Mains', price: d.price,
      diet: diet.diet, dietReason: diet.reason, jain: classifyJain(d.name, d.category ?? '', diet.diet), allergens: classifyAllergens(d.name, d.category ?? ''),
      spiceLevel: classifySpice(d.name, d.category ?? ''), cuisines, prepTimeMinutes: 15, inStock: d.inStock ?? true, sourceDatasetId: 'test-fixture-synthetic',
    });
  }
  invalidateCatalogCache();
  resetVocabularyCache();
}

export async function evalToken(profile: { diet: string; allergens?: string[]; city: string; budget: number }): Promise<string> {
  const r = await api().post('/api/eval/token').send({ allergens: [], ...profile });
  if (r.status !== 201) throw new Error(`eval token failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.token;
}

export const auth = (t: string) => ({ Authorization: `Bearer ${t}` });

/** Find a real dish in the fixture via the public API (so tests don't hardcode IDs). */
export async function findDish(token: string, filters: Record<string, string | number>) {
  const qs = new URLSearchParams(Object.entries(filters).map(([k, v]) => [k, String(v)])).toString();
  const r = await api().get(`/api/restaurants?${qs}`).set(auth(token));
  if (r.status !== 200) throw new Error(JSON.stringify(r.body));
  const rest = r.body.restaurants[0];
  if (!rest) throw new Error(`no restaurant for ${qs}`);
  return { restaurant: rest, dish: rest.matchingDishes[0] };
}
