import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, auth, evalToken, findDish, setupDb, teardownDb } from './helpers.js';

beforeAll(setupDb);
afterAll(teardownDb);

describe('auth & profile', () => {
  it('register, login, me, logout revokes token', async () => {
    const reg = await api().post('/api/auth/register').send({ email: 'asha@example.com', password: 'supersecret1', name: 'Asha', diet: 'veg', allergens: ['Peanuts', 'milk'], city: 'Bengaluru', defaultBudget: 400 });
    expect(reg.status).toBe(201);
    expect(reg.body.user.allergens).toEqual(['peanuts', 'dairy']);
    expect(reg.body.user).not.toHaveProperty('passwordHash');
    const dup = await api().post('/api/auth/register').send({ email: 'asha@example.com', password: 'supersecret1' });
    expect(dup.status).toBe(409);
    const bad = await api().post('/api/auth/login').send({ email: 'asha@example.com', password: 'wrong-password' });
    expect(bad.status).toBe(401);
    const login = await api().post('/api/auth/login').send({ email: 'asha@example.com', password: 'supersecret1' });
    expect(login.status).toBe(200);
    const t = login.body.token;
    expect((await api().get('/api/auth/me').set(auth(t))).body.user.email).toBe('asha@example.com');
    expect((await api().post('/api/auth/logout').set(auth(t))).status).toBe(200);
    expect((await api().get('/api/auth/me').set(auth(t))).status).toBe(401);
  });

  it('profile preferences and Swiggy-style addresses (save, edit, select, delete)', async () => {
    const reg = await api().post('/api/auth/register').send({ name: 'Ravi', email: 'ravi@example.com', password: 'supersecret1' });
    expect(reg.status).toBe(201);
    expect(reg.body.user).toMatchObject({ name: 'Ravi', allergens: [], addresses: [], selectedAddressId: null });
    const t = reg.body.token;
    const p = await api().patch('/api/profile').set(auth(t)).send({ diet: 'jain', allergens: ['cashew'], defaultBudget: 650 });
    expect(p.body.user).toMatchObject({ diet: 'jain', allergens: ['tree_nuts'], defaultBudget: 650 });
    expect((await api().patch('/api/profile').set(auth(t)).send({ diet: 'carnivore' })).status).toBe(400);

    const home = await api().post('/api/profile/addresses').set(auth(t)).send({ type: 'home', house: 'Flat 302', building: 'Green Residency', street: 'Anna Salai', landmark: 'Near metro', locality: 'T Nagar', city: 'Chennai', state: 'Tamil Nadu', pincode: '600017' });
    expect(home.status).toBe(201);
    expect(home.body.user.addresses[0]).toMatchObject({ type: 'home', label: 'Home', house: 'Flat 302', city: 'Chennai', state: 'Tamil Nadu', pincode: '600017', isDefault: true, fromGeolocation: false });
    expect(home.body.user.city).toBe('Chennai');
    expect((await api().post('/api/profile/addresses').set(auth(t)).send({ house: '1', city: 'Chennai', pincode: '12' })).status).toBe(400);
    expect((await api().post('/api/profile/addresses').set(auth(t)).send({ house: '1', street: 'MI Road', city: 'Jaipur', state: 'Rajasthan', pincode: '302001' })).body.error.message).toMatch(/Choose one of/);
    expect((await api().post('/api/profile/addresses').set(auth(t)).send({ house: '1' })).status).toBe(400);

    const work = await api().post('/api/profile/addresses').set(auth(t)).send({ type: 'work', house: '5th floor', street: 'Bandra Kurla', city: 'Mumbai', state: 'Maharashtra', pincode: '400051', lat: 19.06, lng: 72.86, fromGeolocation: true });
    const workId = work.body.addressId;
    expect(work.body.user).toMatchObject({ city: 'Mumbai', selectedAddressId: workId });
    const homeId = work.body.user.addresses[0].id;
    // selecting an address switches the city used by search / Genie
    const s1 = await api().post(`/api/profile/addresses/${homeId}/select`).set(auth(t));
    expect(s1.body.user).toMatchObject({ city: 'Chennai', selectedAddressId: homeId });
    const search = await api().get('/api/restaurants?limit=3').set(auth(t));
    expect(search.body.city).toBe('Chennai');
    const e = await api().patch(`/api/profile/addresses/${workId}`).set(auth(t)).send({ landmark: 'Opp. mall', type: 'other', label: 'Office' });
    expect(e.body.user.addresses[1]).toMatchObject({ landmark: 'Opp. mall', label: 'Office', lat: 19.06 });
    const del = await api().delete(`/api/profile/addresses/${homeId}`).set(auth(t));
    expect(del.body.user.addresses).toHaveLength(1);
    expect(del.body.user).toMatchObject({ selectedAddressId: workId, city: 'Mumbai' });
    const list = await api().get('/api/profile/addresses').set(auth(t));
    expect(list.body.addresses).toHaveLength(1);
    // isolation: another user cannot touch this address
    const other = (await api().post('/api/auth/register').send({ email: 'x@example.com', password: 'supersecret1' })).body.token;
    expect((await api().delete(`/api/profile/addresses/${workId}`).set(auth(other))).status).toBe(404);
  });

  it('POST /api/eval/token creates a fresh user with the given profile', async () => {
    const r = await api().post('/api/eval/token').send({ diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', budget: 500 });
    expect(r.status).toBe(201);
    expect(Object.keys(r.body)).toEqual(['token']);
    const me = await api().get('/api/auth/me').set(auth(r.body.token));
    expect(me.body.user).toMatchObject({ diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', defaultBudget: 500, isEvalUser: true });
    const r2 = await api().post('/api/eval/token').send({ diet: 'veg', allergens: ['peanuts'], city: 'Bengaluru', budget: 500 });
    expect(r2.body.token).not.toBe(r.body.token);
    expect((await api().post('/api/eval/token').send({ diet: 'keto', city: 'X', budget: 1 })).status).toBe(400);
  });

  it('rejects missing/invalid tokens', async () => {
    expect((await api().get('/api/cart')).status).toBe(401);
    expect((await api().get('/api/cart').set(auth('garbage'))).status).toBe(401);
  });
});

describe('catalog search', () => {
  it('applies the profile diet and city; ETA and filters', async () => {
    const t = await evalToken({ diet: 'veg', city: 'Bengaluru', budget: 500 });
    const r = await api().get('/api/restaurants?maxPrice=250&limit=10').set(auth(t));
    expect(r.status).toBe(200);
    expect(r.body.cityFound).toBe(true);
    expect(r.body.restaurants.length).toBeGreaterThan(0);
    for (const rest of r.body.restaurants) {
      expect(rest.city).toBe('Bengaluru');
      for (const d of rest.matchingDishes) {
        expect(d.diet).toBe('veg');
        expect(d.price).toBeLessThanOrEqual(250);
      }
    }
    const spicy = await api().get('/api/restaurants?minSpice=3&maxEtaMinutes=45').set(auth(t));
    for (const rest of spicy.body.restaurants) for (const d of rest.matchingDishes) {
      expect(d.spiceLevel).toBe(3);
      expect(d.etaMinutes).toBeLessThanOrEqual(45);
    }
  });

  it('six supported cities only; never substitutes another city', async () => {
    // unsupported cities are refused everywhere (eval token, search, profile) — never swapped
    const bad = await api().post('/api/eval/token').send({ diet: 'nonveg', allergens: [], city: 'Bobbili', budget: 500 });
    expect(bad.status).toBe(422);
    expect(bad.body.error).toMatchObject({ code: 'UNSUPPORTED_CITY', details: { supportedCities: ['Visakhapatnam', 'Bengaluru', 'Chennai', 'New Delhi', 'Mumbai', 'Hyderabad', 'Pune'] } });
    const t = await evalToken({ diet: 'nonveg', city: 'Hyderabad', budget: 500 });
    for (const c of ['Kolkata', 'Bobbili', 'Jaipur']) {
      const x = await api().get(`/api/restaurants?query=biryani&city=${c}`).set(auth(t));
      expect(x.status, c).toBe(422);
      expect(x.body.error.code).toBe('UNSUPPORTED_CITY');
      expect((await api().get(`/api/dishes/search?q=biryani&city=${c}`).set(auth(t))).body.error.code).toBe('UNSUPPORTED_CITY');
    }
    expect((await api().patch('/api/profile').set(auth(t)).send({ city: 'Kolkata' })).body.error.code).toBe('UNSUPPORTED_CITY');
    expect((await api().patch('/api/profile').set(auth(t)).send({ city: 'bangalore' })).body.user.city).toBe('Bengaluru');
    // a supported city with no imported menus (Visakhapatnam): honest, no restaurant from another city
    const r = await api().get('/api/restaurants?query=biryani&city=Visakhapatnam').set(auth(t));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ city: 'Visakhapatnam', cityFound: false });
    expect(r.body.restaurants.every((x: any) => x.kind === 'store')).toBe(true);
    const other = await api().get('/api/restaurants?query=biryani&city=Hyderabad').set(auth(t));
    expect(other.body.cityFound).toBe(true);
    for (const rest of other.body.restaurants) if (rest.kind !== 'store') expect(rest.city).toBe('Hyderabad');
  });

  it('jain users only see verified Jain dishes; allergen users never see declared allergens', async () => {
    const t = await evalToken({ diet: 'jain', city: 'Chennai', budget: 800 });
    const r = await api().get('/api/restaurants?limit=10').set(auth(t));
    expect(r.body.restaurants.length).toBeGreaterThan(0);
    for (const rest of r.body.restaurants) for (const d of rest.matchingDishes) expect(d.jain).toBe('yes');

    const t2 = await evalToken({ diet: 'veg', allergens: ['dairy'], city: 'Bengaluru', budget: 800 });
    const r2 = await api().get('/api/restaurants?query=paneer').set(auth(t2));
    for (const rest of r2.body.restaurants) for (const d of rest.matchingDishes) {
      expect(d.allergenDeclarations.join(' ')).not.toMatch(/dairy/);
      expect(d.safety.verdict).toBe('unverified');
    }
  });

  it('menu hides unsafe dishes and lists cuisines/cities from the data', async () => {
    const t = await evalToken({ diet: 'veg', city: 'Hyderabad', budget: 800 });
    const { restaurant } = await findDish(t, { limit: 1 });
    const m = await api().get(`/api/restaurants/${restaurant.restaurantId}/menu?limit=200`).set(auth(t));
    expect(m.status).toBe(200);
    expect(m.body.dishes.every((d: any) => d.diet === 'veg')).toBe(true);
    const all = await api().get(`/api/restaurants/${restaurant.restaurantId}/menu?limit=200&includeUnavailable=true`).set(auth(t));
    expect(all.body.dishes.length).toBeGreaterThanOrEqual(m.body.dishes.length);
    const cu = await api().get('/api/meta/cuisines');
    expect(cu.body.count).toBeGreaterThan(5);
    const ci = await api().get('/api/meta/cities');
    expect(ci.body.cities.map((c: any) => c.city)).toEqual(['Visakhapatnam', 'Bengaluru', 'Chennai', 'New Delhi', 'Mumbai', 'Hyderabad', 'Pune']);
    expect(ci.body.cities.find((c: any) => c.city === 'Visakhapatnam')).toMatchObject({ state: 'Andhra Pradesh', restaurants: 0 }); // no imported data → 0, never invented
    expect(ci.body.cities.find((c: any) => c.city === 'Hyderabad').restaurants).toBeGreaterThan(0);
  });
});
