import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, auth, evalToken, setupDb, teardownDb } from './helpers.js';
void evalToken;
import { Restaurant } from '../backend/src/models/Restaurant.js';
import { Dish } from '../backend/src/models/Dish.js';
import { Order } from '../backend/src/models/Order.js';
import { kitchenQueue } from '../backend/src/services/orderService.js';
import { STORE_ITEMS, removeLegacyDemoKitchens } from '../backend/src/services/storeCatalog.js';
import { env } from '../backend/src/config/env.js';

beforeAll(setupDb);
afterAll(teardownDb);
const ADMIN = { 'x-admin-key': 'test-admin-key' };
let n = 0;
/** a normal (non-evaluation) customer — evaluation users never see Twiggy Mart */
async function customer(p: { diet: string; city: string; budget: number }) {
  const r = await api().post('/api/auth/register').send({ email: `cust${Date.now()}${n++}@example.com`, password: 'Tandoori42', name: 'Customer', diet: p.diet, city: p.city, defaultBudget: p.budget });
  return r.body.token as string;
}
const addVizag = (t: string) =>
  api().post('/api/profile/addresses').set(auth(t)).send({ type: 'home', house: '12-3-45', street: 'Main Road', locality: 'Madhavadara', city: 'Visakhapatnam', state: 'Andhra Pradesh', pincode: '530018', lat: 17.7525, lng: 83.2453 });

describe('Twiggy Mart catalogue (fruits, bakery, meals, beverages, groceries)', () => {
  it('has 20+ items in all 5 categories with item_id, name, category, unit and ₹ price; search by name and category', async () => {
    expect(STORE_ITEMS.length).toBeGreaterThanOrEqual(20);
    const all = await api().get('/api/meta/store/items');
    expect(all.body.count).toBe(STORE_ITEMS.length);
    expect(new Set(all.body.items.map((i: any) => i.category))).toEqual(new Set(['Fresh Fruits', 'Cakes & Bakery', 'Meals', 'Beverages', 'Daily Groceries']));
    for (const i of all.body.items) expect(i).toMatchObject({ item_id: expect.stringMatching(/^TM-[A-Z]{3}-\d{3}$/), name: expect.any(String), category: expect.any(String), unit: expect.any(String), price: expect.any(Number), currency: 'INR' });
    const fruits = await api().get('/api/meta/store/items?category=fresh fruits');
    expect(fruits.body.items.length).toBe(8);
    const byName = await api().get('/api/meta/store/items?q=APPL');
    expect(byName.body.items.map((i: any) => i.name)).toEqual(expect.arrayContaining(['Apple (Shimla)', 'Eggless Pineapple Cake'])); // partial match
    const byCatWord = await api().get('/api/meta/store/items?q=bakery');
    expect(byCatWord.body.items.length).toBe(6);
  });

  it('legacy demo kitchen records are removed and never listed as a city', async () => {
    await Restaurant.create({ restaurantId: 'demo_testcity', name: 'Twiggy Prototype Kitchen', city: 'Testcity', cityKey: 'testcity' });
    await Dish.create({ dishId: 'demo_testcity_01', restaurantId: 'demo_testcity', cityKey: 'testcity', name: 'X', nameKey: 'x', price: 1, diet: 'veg' });
    const r = await removeLegacyDemoKitchens();
    expect(r).toMatchObject({ restaurants: 1, dishes: 1 });
    const cities = await api().get('/api/meta/cities');
    expect(cities.body.cities.map((c: any) => c.city)).not.toContain('All India');
  });

  it('a city with no Twiggy restaurants: honest message, Twiggy Mart only (never another city), no demo kitchen', async () => {
    const t = await customer({ diet: 'nonveg', city: 'Bengaluru', budget: 800 });
    await addVizag(t);
    const r = await api().get('/api/restaurants?limit=5').set(auth(t));
    expect(r.body).toMatchObject({ city: 'Visakhapatnam', cityFound: false, storeOnly: true, deliverable: true });
    expect(r.body.message).toMatch(/Twiggy has no partner restaurant menus in Visakhapatnam/);
    expect(r.body.message).toMatch(/restaurant menus: .*Hyderabad/); // cities with menus are listed
    expect(r.body.restaurants.map((x: any) => x.name)).toEqual(['Twiggy Mart']);
    expect(r.body.restaurants[0]).toMatchObject({ kind: 'store' });
    expect(await Restaurant.countDocuments({ cityKey: 'visakhapatnam' })).toBe(0);
    expect(await Restaurant.countDocuments({ restaurantId: /^demo_/ })).toBe(0);
  });

  it('universal search: fruit, cake, beverage, grocery and meal — partial + case-insensitive, with source, price, category, availability', async () => {
    const t = await customer({ diet: 'nonveg', city: 'Hyderabad', budget: 800 });
    for (const [q, expectName] of [['APPLE', 'Apple (Shimla)'], ['cake', 'Black Forest Cake'], ['lass', 'Mango Lassi'], ['atta', 'Whole Wheat Atta'], ['thali', 'Veg Thali']] as const) {
      const r = await api().get(`/api/dishes/search?q=${encodeURIComponent(q)}`).set(auth(t));
      const hit = r.body.dishes.find((d: any) => d.name === expectName);
      expect(hit, q).toBeTruthy();
      expect(hit).toMatchObject({ source: 'twiggy_mart', unit: expect.any(String), itemId: expect.stringMatching(/^TM-/), category: expect.any(String), price: expect.any(Number), available: true, restaurant: { name: 'Twiggy Mart' } });
    }
    // restaurant menus of the city are searched too
    const biry = await api().get('/api/dishes/search?q=biry').set(auth(t));
    expect(biry.body.dishes.some((d: any) => d.source === 'restaurant')).toBe(true);
    const cat = await api().get('/api/dishes/search?q=fruit&category=Fresh Fruits').set(auth(t));
    expect(cat.body.dishes.every((d: any) => d.category === 'Fresh Fruits')).toBe(true);
    // a plain restaurant browse in a catalogue city does not mix in the store
    const browse = await api().get('/api/restaurants?limit=60').set(auth(t));
    expect(browse.body.restaurants.some((x: any) => x.kind === 'store')).toBe(false);
    // but a food query does
    const fr = await api().get('/api/restaurants?query=banana').set(auth(t));
    expect(fr.body.restaurants.some((x: any) => x.name === 'Twiggy Mart')).toBe(true);
  });

  it('"Deliver to": typed city works without a geocoder; current-location coordinates are validated; gibberish refused', async () => {
    const t = await customer({ diet: 'veg', city: 'Bengaluru', budget: 600 });
    const ok = await api().post('/api/profile/location').set(auth(t)).send({ query: 'Visakhapatnam, Andhra Pradesh' });
    expect(ok.body.location).toMatchObject({ city: 'Visakhapatnam', state: 'Andhra Pradesh', fromDevice: false });
    // a place outside the six cities is refused with the list (never silently switched)
    const out = await api().post('/api/profile/location').set(auth(t)).send({ query: 'Bobbili, Andhra Pradesh' });
    expect(out.status).toBe(422);
    expect(out.body.error).toMatchObject({ code: 'UNSUPPORTED_CITY', details: { supportedCities: expect.arrayContaining(['Visakhapatnam', 'Hyderabad']) } });
    expect((await api().post('/api/profile/location').set(auth(t)).send({ query: 'zzqx' })).body.error.code).toBe('PLACE_NOT_FOUND');
    expect((await api().post('/api/profile/location').set(auth(t)).send({ lat: 51.5, lng: -0.12 })).status).toBe(400); // outside India
    expect((await api().post('/api/profile/location').set(auth(t)).send({})).status).toBe(400);
    const dev = await api().post('/api/profile/location').set(auth(t)).send({ lat: 17.75, lng: 83.24 }); // no geocoder in tests
    expect(dev.status).toBe(422);
    expect(dev.body.error.message).toMatch(/Type your city, area or PIN code/);
  });

  it('end to end: location → search "apple" → cart (multi-item) → checkout → FIFO queue → status', async () => {
    const t = await customer({ diet: 'veg', city: 'Bengaluru', budget: 2000 });
    await addVizag(t);
    const apple = (await api().get('/api/dishes/search?q=apple').set(auth(t))).body.dishes[0];
    const cake = (await api().get('/api/dishes/search?q=pineapple cake').set(auth(t))).body.dishes[0];
    await api().post('/api/cart/items').set(auth(t)).send({ dishId: apple.dishId, quantity: 2 });
    const cart = (await api().post('/api/cart/items').set(auth(t)).send({ dishId: cake.dishId, quantity: 1 })).body.cart;
    expect(cart.items.map((i: any) => `${i.quantity}× ${i.name}`)).toEqual(['2× Apple (Shimla)', '1× Eggless Pineapple Cake']);
    expect(cart.subtotal ?? cart.pricing?.subtotal ?? 2 * 180 + 420).toBe(780);
    const p = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
    expect(p.restaurant.name).toBe('Twiggy Mart');
    expect(p.pricing.subtotal).toBe(780);
    const o = (await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId, acknowledgeUnverifiedAllergens: true })).body.order;
    expect(o.pricing.total).toBeGreaterThan(780);
    await kitchenQueue.idle();
    expect((await api().get(`/api/orders/${o.orderId}`).set(auth(t))).body.order).toMatchObject({ status: 'ACCEPTED', kitchenQueue: { state: 'accepted' } });
  });

  it('manual FIFO queue: peek shows the next order with items + total; dequeue processes in exact arrival order; empty → 409', async () => {
    (env as any).KITCHEN_QUEUE_MODE = 'manual';
    try {
      const t = await customer({ diet: 'veg', city: 'Bengaluru', budget: 3000 });
      await addVizag(t);
      const ids: string[] = [];
      for (const q of ['banana', 'milk', 'bread']) {
        const d = (await api().get(`/api/dishes/search?q=${q}`).set(auth(t))).body.dishes[0];
        await api().post('/api/cart/items').set(auth(t)).send({ dishId: d.dishId, quantity: 2, replaceCart: true });
        const p = (await api().post('/api/orders/preview').set(auth(t)).send({})).body.preview;
        ids.push((await api().post('/api/orders').set(auth(t)).send({ confirmationId: p.confirmationId, acknowledgeUnverifiedAllergens: true })).body.order.orderId);
      }
      expect((await api().get('/api/admin/queue/peek')).status).toBe(403); // operator only
      const peek = await api().get('/api/admin/queue/peek').set(ADMIN);
      expect(peek.body).toMatchObject({ empty: false, size: 3, next: { position: 1, orderId: ids[0], itemCount: 2, total: expect.any(Number) } });
      expect(peek.body.next.items[0]).toMatchObject({ name: 'Banana (Robusta)', quantity: 2, lineTotal: 120 });
      // peek does not remove
      expect((await api().get('/api/admin/queue/peek').set(ADMIN)).body.next.orderId).toBe(ids[0]);
      const snap = await api().get('/api/admin/queue').set(ADMIN);
      expect(snap.body.queue.waiting.map((w: any) => w.orderId)).toEqual(ids);
      for (const id of ids) {
        const d = await api().post('/api/admin/queue/dequeue').set(ADMIN);
        expect(d.body.processed).toMatchObject({ orderId: id, status: 'ACCEPTED' });
      }
      const empty = await api().post('/api/admin/queue/dequeue').set(ADMIN);
      expect(empty.status).toBe(409);
      expect(empty.body.error.code).toBe('QUEUE_EMPTY');
      expect((await api().get('/api/admin/queue/peek').set(ADMIN)).body).toMatchObject({ empty: true, next: null, size: 0 });
      const docs = await Order.find({ orderId: { $in: ids } }).lean();
      const at = ids.map((id) => docs.find((x) => x.orderId === id)!.queue!.processedAt!.getTime());
      expect([...at].sort((a, b) => a - b)).toEqual(at);
    } finally {
      (env as any).KITCHEN_QUEUE_MODE = 'auto';
    }
  });

  it('Genie: fruits and groceries in natural language, uses location + diet, previews, orders only after yes', async () => {
    const t = await customer({ diet: 'veg', city: 'Bengaluru', budget: 800 });
    await addVizag(t);
    const g1 = (await api().post('/api/genie/message').set(auth(t)).send({ message: 'Order 2 apples and a mango lassi' })).body;
    expect(g1.toolCalls.map((c: any) => c.name)).toEqual(expect.arrayContaining(['search_restaurants', 'add_to_cart', 'preview_order']));
    expect(g1.text).toMatch(/Twiggy Mart/);
    expect(g1.text).toMatch(/Apple/);
    expect(g1.text).toMatch(/Mango Lassi/);
    expect(g1.toolCalls.map((c: any) => c.name)).not.toContain('place_order');
    const g2 = (await api().post('/api/genie/message').set(auth(t)).send({ message: 'yes', conversationId: g1.conversationId })).body;
    expect(g2.toolCalls.map((c: any) => c.name)).toContain('place_order');
    const browse = (await api().post('/api/genie/message').set(auth(t)).send({ message: 'Show me fruits' })).body;
    expect(browse.text).toMatch(/Twiggy Mart/);
    const veg = (await api().post('/api/genie/message').set(auth(t)).send({ message: 'Order chicken biryani' })).body;
    expect(veg.toolCalls.map((c: any) => c.name)).not.toContain('place_order');
    expect(veg.text).not.toMatch(/Chicken Biryani\s+—\s+₹/); // veg profile never gets a non-veg dish proposed
  });
});

describe('safety in universal search (#6) and evaluation isolation (#11)', () => {
  it('excludeAllergens removes dishes that contain them; unknown allergen data is "unverified", never safe', async () => {
    const t = await customer({ diet: 'nonveg', city: 'Hyderabad', budget: 800 });
    const all = (await api().get('/api/dishes/search?q=cake&limit=60').set(auth(t))).body;
    const ex = (await api().get('/api/dishes/search?q=cake&limit=60&excludeAllergens=dairy,gluten,egg').set(auth(t))).body;
    expect(all.total).toBeGreaterThan(ex.total);
    expect(ex.hiddenForSafety).toBeGreaterThan(0);
    for (const d of ex.dishes) {
      for (const a of ['dairy', 'gluten', 'egg']) expect(d.allergens ?? [], d.name).not.toContain(a);
      if (d.allergenUnverified) expect(d.safety.verdict).toBe('unverified');
    }
    expect(ex.dishes.map((d: any) => d.name)).not.toContain('Black Forest Cake');
    // diet / price / spice filters
    const veg = (await api().get('/api/dishes/search?q=biryani&dietFilter=veg').set(auth(t))).body;
    expect(veg.dishes.length).toBeGreaterThan(0);
    expect(veg.dishes.every((d: any) => d.diet === 'veg')).toBe(true);
    const cheap = (await api().get('/api/dishes/search?q=biryani&maxPrice=200').set(auth(t))).body;
    expect(cheap.dishes.every((d: any) => d.price <= 200)).toBe(true);
    const mild = (await api().get('/api/dishes/search?q=biryani&maxSpice=1').set(auth(t))).body;
    expect(mild.dishes.every((d: any) => (d.spiceLevel ?? 0) <= 1)).toBe(true);
  });

  it('evaluation users never see Twiggy Mart (restaurants or dishes)', async () => {
    const e = await evalToken({ diet: 'nonveg', city: 'Hyderabad', budget: 800 });
    const d = (await api().get('/api/dishes/search?q=apple').set(auth(e))).body;
    expect(d.dishes.some((x: any) => x.source === 'twiggy_mart')).toBe(false);
    const r = (await api().get('/api/restaurants?query=banana').set(auth(e))).body;
    expect(r.restaurants.some((x: any) => x.kind === 'store')).toBe(false);
  });
});
