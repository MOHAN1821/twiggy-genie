import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, auth, evalToken, findDish, setupDb, teardownDb } from './helpers.js';
import { canonicaliseCities, cityKey, matchServedCity } from '../backend/src/domain/city.js';

beforeAll(setupDb);
afterAll(teardownDb);

describe('city normalisation (never drop records for spelling)', () => {
  const served = ['Bengaluru', 'Hyderabad', 'New Delhi', 'Gurgaon', 'Bhubaneswar', 'Kochi'].map((c) => ({ city: c, cityKey: cityKey(c) }));
  it('matches case, spacing, aliases, state suffixes and small typos', () => {
    for (const [input, want] of [
      ['BENGALURU ', 'Bengaluru'], ['Bangalore', 'Bengaluru'], ['Bengaluru Urban', 'Bengaluru'], ['Bengaluru, Karnataka', 'Bengaluru'],
      ['hyderbad', 'Hyderabad'], ['Hyderabad - Telangana', 'Hyderabad'], ['delhi', 'New Delhi'], ['New  Delhi', 'New Delhi'],
      ['Gurugram', 'Gurgaon'], ['Cochin', 'Kochi'], ['Bhubaneshwar', 'Bhubaneswar'],
    ]) expect(matchServedCity(input, served)?.city, input).toBe(want);
  });
  it('never substitutes an unrelated city', () => {
    for (const c of ['Bobbili', 'Pune', 'Vizianagaram', 'Atlantis', 'Goa']) expect(matchServedCity(c, served), c).toBeNull();
  });
  it('import keeps every record and unifies city spellings', () => {
    const rs = [{ city: 'Bengaluru' }, { city: 'bengaluru ' }, { city: 'Bangalore' }, { city: 'Bengaluru' }, { city: 'Mumbai' }];
    const ds = [{ city: 'BANGALORE' }];
    canonicaliseCities(rs, ds);
    expect(rs).toHaveLength(5);
    expect(rs.map((r) => r.city)).toEqual(['Bengaluru', 'Bengaluru', 'Bengaluru', 'Bengaluru', 'Mumbai']);
    expect(ds[0].city).toBe('Bengaluru');
  });
});

describe('Discover API', () => {
  it('returns restaurants for differently-spelled served cities, with price range and pagination', async () => {
    const t = await evalToken({ diet: 'nonveg', city: 'Bengaluru', budget: 1000 });
    const cities = (await api().get('/api/meta/cities').set(auth(t))).body.cities;
    const blr = cities.find((c: any) => c.city === 'Bengaluru');
    expect(blr.restaurants).toBeGreaterThan(0);
    for (const spelling of ['bengaluru', 'Bangalore', ' BENGALURU ', 'Bengaluru Urban']) {
      const r = await api().get(`/api/restaurants?city=${encodeURIComponent(spelling)}&limit=60`).set(auth(t));
      expect(r.status, spelling).toBe(200);
      expect(r.body).toMatchObject({ cityFound: true, city: 'Bengaluru', deliverable: true });
      expect(r.body.restaurants.length).toBe(Math.min(60, r.body.totalRestaurants));
    }
    const all = (await api().get('/api/restaurants?limit=60').set(auth(t))).body;
    expect(all.totalRestaurants).toBe(blr.restaurants); // every open Bengaluru restaurant with a menu is listed
    const card = all.restaurants[0];
    expect(card.priceMin).toBeLessThanOrEqual(card.priceMax);
    expect(card).toHaveProperty('imageUrl', null); // source has no images → none invented
    const p1 = (await api().get('/api/restaurants?limit=2&offset=0').set(auth(t))).body.restaurants.map((r: any) => r.restaurantId);
    const p2 = (await api().get('/api/restaurants?limit=2&offset=2').set(auth(t))).body.restaurants.map((r: any) => r.restaurantId);
    expect(p1).toHaveLength(2);
    expect(p2.some((id: string) => p1.includes(id))).toBe(false);
  });

  it('an address outside the six cities is refused; Secunderabad is saved as Hyderabad and gets Hyderabad restaurants', async () => {
    const reg = await api().post('/api/auth/register').send({ name: 'Bobbili user', email: 'bobbili@example.com', password: 'supersecret1' });
    const t = reg.body.token;
    const bad = await api().post('/api/profile/addresses').set(auth(t)).send({ type: 'home', house: '1-2', street: 'Main Road', city: 'Bobbili', state: 'Andhra Pradesh', pincode: '535558', lat: 18.573, lng: 83.358, fromGeolocation: true });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/Choose one of: Visakhapatnam, Bengaluru, Chennai, New Delhi, Mumbai, Hyderabad, Pune/);
    const sec = await api().post('/api/profile/addresses').set(auth(t)).send({ type: 'home', house: '4', street: 'SD Road', city: 'Secunderabad', state: 'Telangana', pincode: '500003', lat: 17.4399, lng: 78.4983 });
    expect(sec.status).toBe(201);
    expect(sec.body.user).toMatchObject({ city: 'Hyderabad' });
    const r = (await api().get('/api/restaurants').set(auth(t))).body;
    expect(r).toMatchObject({ city: 'Hyderabad', cityFound: true });
    for (const x of r.restaurants) if (x.kind !== 'store') expect(x.city).toBe('Hyderabad');
  });

  it('sorts by rating, delivery time and distance', async () => {
    const t = await evalToken({ diet: 'nonveg', city: 'Bengaluru', budget: 1000 });
    const by = async (s: string) => (await api().get(`/api/restaurants?limit=60&sortBy=${s}`).set(auth(t))).body.restaurants;
    const rating = (await by('rating')).map((r: any) => r.rating ?? -1);
    expect(rating).toEqual([...rating].sort((a, b) => b - a));
    const eta = (await by('eta')).map((r: any) => r.etaMinutes);
    expect(eta).toEqual([...eta].sort((a, b) => a - b));
    const dist = (await by('distance')).map((r: any) => r.distanceKm);
    expect(dist).toEqual([...dist].sort((a, b) => a - b));
  });

  it('a restaurant with no orderable dishes is discovery only', async () => {
    const { Restaurant } = await import('../backend/src/models/Restaurant.js');
    // synthetic, test-DB-only record: a listing with no menu
    await Restaurant.create({ restaurantId: 'rst_test_nomenu', name: 'TEST No Menu Kitchen', city: 'Bengaluru', cityKey: 'bengaluru', locality: 'Test', cuisines: [] });
    const t = await evalToken({ diet: 'nonveg', city: 'Bengaluru', budget: 1000 });
    const d = (await api().get('/api/restaurants/rst_test_nomenu').set(auth(t))).body.restaurant;
    expect(d).toMatchObject({ orderableDishes: 0, ordering: 'unavailable' });
    const list = (await api().get('/api/restaurants?limit=60').set(auth(t))).body.restaurants.map((r: any) => r.restaurantId);
    expect(list).not.toContain('rst_test_nomenu'); // never listed as an ordering restaurant
    const menu = (await api().get('/api/restaurants/rst_test_nomenu/menu').set(auth(t))).body;
    expect(menu.dishes).toEqual([]);
    await Restaurant.deleteOne({ restaurantId: 'rst_test_nomenu' });
  });

  it('no external restaurant discovery endpoint; address suggestions never fabricate places without a provider', async () => {
    const t = await evalToken({ diet: 'veg', city: 'Bengaluru', budget: 500 });
    // external restaurant discovery was removed entirely: Twiggy shows only its own partners and Twiggy Mart
    expect((await api().get('/api/discovery/nearby?lat=18.624&lng=83.373').set(auth(t))).status).toBe(404);
    const sg = (await api().get('/api/geo/suggest?q=Antipeta').set(auth(t))).body;
    expect(sg.suggestions).toEqual([]);
  });

  it('browsing another city is allowed but ordering from it is refused', async () => {
    const t = await evalToken({ diet: 'nonveg', city: 'Hyderabad', budget: 1500 });
    const browse = await api().get('/api/restaurants?city=Mumbai').set(auth(t));
    expect(browse.body).toMatchObject({ cityFound: true, city: 'Mumbai', deliverable: false, deliveryCity: 'Hyderabad' });
    const rid = browse.body.restaurants[0].restaurantId;
    const details = await api().get(`/api/restaurants/${rid}`).set(auth(t));
    expect(details.body.restaurant.deliverable).toBe(false);
    const { dish } = await findDish(t, { city: 'Mumbai' });
    const add = await api().post('/api/cart/items').set(auth(t)).send({ dishId: dish.dishId, quantity: 1 });
    expect(add.status).toBe(422);
    expect(add.body.error.code).toBe('OUTSIDE_DELIVERY_AREA');
    // the home city still works
    const { dish: home } = await findDish(t, { city: 'Hyderabad' });
    expect((await api().post('/api/cart/items').set(auth(t)).send({ dishId: home.dishId, quantity: 1 })).status).toBeLessThan(300);
  });

  it('location services fall back gracefully without API keys', async () => {
    const t = await evalToken({ diet: 'veg', city: 'Bengaluru', budget: 500 });
    const cfg = (await api().get('/api/geo/config')).body;
    expect(cfg).toMatchObject({ googleMaps: false, routes: false });
    expect(cfg.externalDiscovery).toBeUndefined();
    expect(JSON.stringify(cfg)).not.toMatch(/key/i);
    expect((await api().get('/api/discovery/external?city=Bengaluru').set(auth(t))).status).toBe(404);
  });
});
