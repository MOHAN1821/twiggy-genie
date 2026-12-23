import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { api, auth, setupDb, teardownDb } from './helpers.js';
import { normalizeIndianPhone } from '../backend/src/services/otpService.js';

beforeAll(setupDb);
afterAll(teardownDb);

describe('phone number + OTP login (development mode: no SMS provider configured)', () => {
  it('normalises Indian mobile numbers and rejects others', () => {
    for (const p of ['9876543210', '+91 98765 43210', '919876543210', '098765-43210']) expect(normalizeIndianPhone(p)).toBe('+919876543210');
    for (const p of ['12345', '5876543210', '+1 415 555 0100', 'abcdefghij']) expect(() => normalizeIndianPhone(p)).toThrow(/valid 10-digit/);
  });

  it('sign up with phone + code, no city/diet/budget/allergens asked; login again; single-use, expiring, attempt-limited codes', async () => {
    const cfg = (await api().get('/api/auth/otp/config')).body;
    expect(cfg).toMatchObject({ sms: false, devMode: true, available: true });

    const r1 = await api().post('/api/auth/otp/request').send({ phone: '98765 43210' });
    expect(r1.status).toBe(200);
    expect(r1.body).toMatchObject({ phone: '+919876543210', delivery: 'dev' });
    expect(r1.body.notice).toMatch(/no SMS was sent/);
    expect(r1.body.devCode).toMatch(/^\d{6}$/);
    // stored hashed only
    const doc: any = await mongoose.connection.db!.collection('otps').findOne({ phone: '+919876543210' });
    expect(doc.codeHash).not.toContain(r1.body.devCode);

    // cool-down
    expect((await api().post('/api/auth/otp/request').send({ phone: '9876543210' })).status).toBe(429);
    // wrong code counts attempts
    const wrong = r1.body.devCode === '000000' ? '111111' : '000000';
    const bad = await api().post('/api/auth/otp/verify').send({ phone: '9876543210', code: wrong });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/4 attempt/);

    const ok = await api().post('/api/auth/otp/verify').send({ phone: '9876543210', code: r1.body.devCode, name: 'Mohan' });
    expect(ok.status).toBe(201);
    expect(ok.body.isNewUser).toBe(true);
    expect(ok.body.user).toMatchObject({ phone: '+919876543210', name: 'Mohan', email: null, addresses: [], selectedAddressId: null });
    const t = ok.body.token;
    expect((await api().get('/api/auth/me').set(auth(t))).body.user.phone).toBe('+919876543210');
    // single use
    expect((await api().post('/api/auth/otp/verify').send({ phone: '9876543210', code: r1.body.devCode })).status).toBe(400);

    // a second phone user (no email) must not collide on the email index
    await mongoose.connection.db!.collection('otps').deleteMany({});
    const r2 = await api().post('/api/auth/otp/request').send({ phone: '9123456780' });
    const ok2 = await api().post('/api/auth/otp/verify').send({ phone: '9123456780', code: r2.body.devCode });
    expect(ok2.status).toBe(201);

    // returning user logs in with a new code, same account
    await mongoose.connection.db!.collection('otps').deleteMany({});
    const r3 = await api().post('/api/auth/otp/request').send({ phone: '+919876543210' });
    const again = await api().post('/api/auth/otp/verify').send({ phone: '9876543210', code: r3.body.devCode });
    expect(again.status).toBe(200);
    expect(again.body.isNewUser).toBe(false);
    expect(again.body.user.id).toBe(ok.body.user.id);
  });

  it('locks a code after 5 wrong attempts', async () => {
    const r = await api().post('/api/auth/otp/request').send({ phone: '9000000001' });
    const wrong = r.body.devCode === '123456' ? '654321' : '123456';
    for (let i = 0; i < 5; i++) await api().post('/api/auth/otp/verify').send({ phone: '9000000001', code: wrong });
    const locked = await api().post('/api/auth/otp/verify').send({ phone: '9000000001', code: r.body.devCode });
    expect(locked.status).toBe(429);
  });
});

describe('default vs active delivery address', () => {
  it('select changes only the active address; default is separate; instructions are stored and used by orders', async () => {
    const r = await api().post('/api/auth/otp/request').send({ phone: '9555500001' });
    const t = (await api().post('/api/auth/otp/verify').send({ phone: '9555500001', code: r.body.devCode })).body.token;
    const A = { type: 'home', house: '12', street: 'Madhavadara Road', city: 'Visakhapatnam', state: 'Andhra Pradesh', pincode: '530018', instructions: 'Ring the bell twice' };
    const home = (await api().post('/api/profile/addresses').set(auth(t)).send(A)).body;
    const homeId = home.addressId;
    expect(home.user).toMatchObject({ selectedAddressId: homeId, defaultAddressId: homeId, city: 'Visakhapatnam' });
    expect(home.user.addresses[0].instructions).toBe('Ring the bell twice');

    const work = (await api().post('/api/profile/addresses').set(auth(t)).send({ ...A, type: 'work', house: '5th floor', street: 'Hitech City Main Road', city: 'Hyderabad', state: 'Telangana', pincode: '500081', instructions: '' })).body;
    expect(work.user).toMatchObject({ selectedAddressId: work.addressId, defaultAddressId: homeId, city: 'Hyderabad' }); // active ≠ default

    const back = (await api().post(`/api/profile/addresses/${homeId}/select`).set(auth(t))).body.user;
    expect(back).toMatchObject({ selectedAddressId: homeId, defaultAddressId: homeId, city: 'Visakhapatnam' });
    const def = (await api().post(`/api/profile/addresses/${work.addressId}/default`).set(auth(t))).body.user;
    expect(def).toMatchObject({ selectedAddressId: homeId, defaultAddressId: work.addressId }); // default changed, active kept

    // deleting the active address falls back to the default
    const del = (await api().delete(`/api/profile/addresses/${homeId}`).set(auth(t))).body.user;
    expect(del).toMatchObject({ selectedAddressId: work.addressId, city: 'Hyderabad' });

    // order snapshot carries the instructions of the active address
    await api().patch(`/api/profile/addresses/${work.addressId}`).set(auth(t)).send({ instructions: 'Leave at reception' });
    const s = (await api().get('/api/restaurants').set(auth(t))).body;
    await api().post('/api/cart/items').set(auth(t)).send({ dishId: s.restaurants[0].matchingDishes[0].dishId, quantity: 1 });
    const prev = (await api().post('/api/orders/preview').set(auth(t)).send({ budget: 5000 })).body.preview;
    const order = (await api().post('/api/orders').set(auth(t)).send({ confirmationId: prev.confirmationId, highValueConfirmed: true, acknowledgeUnverifiedAllergens: true })).body.order;
    expect(order.deliveryAddress).toMatchObject({ city: 'Hyderabad', pincode: '500081', instructions: 'Leave at reception' });
  });
});
