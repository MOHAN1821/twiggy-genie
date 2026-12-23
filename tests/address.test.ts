import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { api, auth, setupDb, teardownDb } from './helpers.js';

beforeAll(setupDb);
afterAll(teardownDb);

const FULL = { type: 'home', house: 'Flat 12', building: 'Sai Residency', street: 'Madhavadara Main Road', landmark: 'Near DPS', locality: 'Madhavadara', city: 'Hyderabad', state: 'Telangana', pincode: '500032' };

async function newUser(email: string) {
  const r = await api().post('/api/auth/register').send({ name: 'Mohan', email, password: 'supersecret1' });
  return r.body.token as string;
}

describe('delivery address: save, validate, persist, use', () => {
  it('validates required fields and the Indian pincode with clear messages', async () => {
    const t = await newUser('addr-validate@example.com');
    for (const [patch, msg] of [
      [{ street: '' }, /Street \/ road is required/],
      [{ house: ' ' }, /House \/ flat no\. is required/],
      [{ pincode: '12345' }, /valid 6-digit Indian pincode/],
      [{ pincode: '012345' }, /valid 6-digit Indian pincode/],
      [{ pincode: undefined }, /Pincode is required/],
      [{ state: 'Atlantis' }, /is in /],
      [{ city: 'Kolkata', state: 'West Bengal', pincode: '700001' }, /Choose one of: Visakhapatnam, Bengaluru, Chennai, New Delhi, Mumbai, Hyderabad, Pune/],
      [{ city: 'Jaipur' }, /Choose one of/],
    ] as const) {
      const r = await api().post('/api/profile/addresses').set(auth(t)).send({ ...FULL, ...patch });
      expect(r.status, JSON.stringify(patch)).toBe(400);
      expect(JSON.stringify(r.body), JSON.stringify(patch)).toMatch(msg);
    }
    // the state follows the city (it may be omitted); a PIN from another city is refused; aliases map to the city
    const od = await api().post('/api/profile/addresses').set(auth(t)).send({ ...FULL, house: 'Plot 4', city: 'vizag', state: undefined, pincode: '530018' });
    expect(od.status, JSON.stringify(od.body)).toBe(201);
    expect(od.body.user.addresses.find((a: any) => a.house === 'Plot 4')).toMatchObject({ city: 'Visakhapatnam', state: 'Andhra Pradesh' });
    const wrongPin = await api().post('/api/profile/addresses').set(auth(t)).send({ ...FULL, house: 'Plot 5', city: 'Chennai', state: undefined, pincode: '560001' });
    expect(wrongPin.status).toBe(400);
    expect(wrongPin.body.error.message).toMatch(/560001 is not a Chennai PIN code/);
    // optional fields really are optional
    const ok = await api().post('/api/profile/addresses').set(auth(t)).send({ ...FULL, building: undefined, landmark: undefined, locality: undefined });
    expect(ok.status).toBe(201);
  });

  it('saves to MongoDB, survives logout/login, blocks duplicate submits, edit/select/delete', async () => {
    const t = await newUser('addr-persist@example.com');
    expect((await api().post('/api/profile/addresses').send(FULL)).status).toBe(401);
    const r = await api().post('/api/profile/addresses').set(auth(t)).send(FULL);
    expect(r.status).toBe(201);
    const id = r.body.addressId;

    // read back straight from MongoDB
    const doc: any = await mongoose.connection.db!.collection('users').findOne({ email: 'addr-persist@example.com' });
    const stored = doc.addresses.find((a: any) => String(a._id) === id);
    expect(stored).toMatchObject({ house: 'Flat 12', street: 'Madhavadara Main Road', city: 'Hyderabad', state: 'Telangana', pincode: '500032', isDefault: true });
    expect(doc.city).toBe('Hyderabad');

    // double click → no duplicate row
    const again = await api().post('/api/profile/addresses').set(auth(t)).send({ ...FULL, house: ' flat 12 ' });
    expect(again.status).toBe(200);
    expect(again.body.duplicate).toBe(true);
    expect(again.body.user.addresses).toHaveLength(1);

    // logout → login → still there
    await api().post('/api/auth/logout').set(auth(t));
    const login = await api().post('/api/auth/login').send({ email: 'addr-persist@example.com', password: 'supersecret1' });
    const t2 = login.body.token;
    expect(login.body.user.addresses[0]).toMatchObject({ id, city: 'Hyderabad', pincode: '500032' });
    expect(login.body.user.selectedAddressId).toBe(id);

    // edit must keep the address complete
    expect((await api().patch(`/api/profile/addresses/${id}`).set(auth(t2)).send({ pincode: '' })).status).toBe(400);
    const ed = await api().patch(`/api/profile/addresses/${id}`).set(auth(t2)).send({ landmark: 'Opp. bus stop' });
    expect(ed.status).toBe(200);
    expect(ed.body.user.addresses[0].landmark).toBe('Opp. bus stop');

    // second address, select, then the selection drives search + cart + order snapshot
    const w = await api().post('/api/profile/addresses').set(auth(t2)).send({ ...FULL, type: 'work', house: '5th floor', street: 'MG Road', city: 'Bengaluru', state: 'Karnataka', pincode: '560001' });
    expect(w.body.user.city).toBe('Bengaluru');
    const s = await api().post(`/api/profile/addresses/${id}/select`).set(auth(t2));
    expect(s.body.user).toMatchObject({ city: 'Hyderabad', selectedAddressId: id });
    const search = (await api().get('/api/restaurants').set(auth(t2))).body;
    expect(search).toMatchObject({ city: 'Hyderabad', cityFound: true, deliverable: true });
    const dish = search.restaurants[0].matchingDishes[0];
    expect((await api().post('/api/cart/items').set(auth(t2)).send({ dishId: dish.dishId, quantity: 1 })).status).toBe(200);
    const prev = (await api().post('/api/orders/preview').set(auth(t2)).send({ budget: 5000 })).body.preview;
    const order = await api().post('/api/orders').set(auth(t2)).send({ confirmationId: prev.confirmationId, highValueConfirmed: true, acknowledgeUnverifiedAllergens: true });
    expect(order.status).toBe(201);
    expect(order.body.order.deliveryAddress).toMatchObject({ city: 'Hyderabad', pincode: '500032' });

    // delete
    const del = await api().delete(`/api/profile/addresses/${w.body.addressId}`).set(auth(t2));
    expect(del.body.user.addresses).toHaveLength(1);
  });

  it('reverse geocoding endpoint never invents an address when no provider is reachable', async () => {
    const t = await newUser('addr-geo@example.com');
    const r = await api().get('/api/geo/reverse?lat=17.7253&lng=83.2958').set(auth(t));
    expect(r.status).toBe(200);
    expect(r.body.result).toBeNull();
    expect(r.body.googleConfigured).toBe(false);
    expect((await api().get('/api/geo/reverse?lat=999&lng=0').set(auth(t))).status).toBe(400);
  });
});
