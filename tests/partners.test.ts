/** Partner menus (CSV) are ADDED for a served city with no public data; nothing else changes. Test-only rows. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, auth, setupDb, teardownDb } from './helpers.js';
import { importPartners } from '../scripts/import-partners.js';
import { invalidateCatalogCache } from '../backend/src/services/catalogService.js';
import { runGenieTurn } from '../backend/src/agent/genie.js';
import { verifyToken } from '../backend/src/services/authService.js';
import { Restaurant } from '../backend/src/models/Restaurant.js';
import { Order } from '../backend/src/models/Order.js';

const CSV = `restaurant_name,city,locality,restaurant_rating,opening_hours,dish_name,category,price,veg_nonveg,spice_level,allergens,prep_time_minutes,is_jain,in_stock
TEST Partner Kitchen,Visakhapatnam,MVP Colony,4.4,00:00-23:59,TEST Veg Biryani,Biryani,220,veg,2,,20,no,yes
TEST Partner Kitchen,Visakhapatnam,MVP Colony,4.4,00:00-23:59,TEST Chicken Biryani,Biryani,280,nonveg,2,,25,no,yes
TEST Partner Kitchen,Visakhapatnam,MVP Colony,4.4,00:00-23:59,TEST Paneer Butter Masala,Curries,240,veg,1,dairy,20,no,yes
TEST Outside Cafe,Bobbili,Main Road,4.0,00:00-23:59,TEST Dosa,Tiffins,60,veg,1,,10,no,yes
`;
let file = '';
beforeAll(async () => {
  await setupDb();
  file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'partners-')), 'visakhapatnam.csv');
  fs.writeFileSync(file, CSV);
});
afterAll(teardownDb);

describe('partner menus for Visakhapatnam (npm run partners:import)', () => {
  it('adds only served-city restaurants, keeps every other record, and Genie can order from them', async () => {
    const before = await Restaurant.countDocuments({ cityKey: { $ne: 'visakhapatnam' } });
    const dry = await importPartners(file, { dryRun: true, log: () => {} });
    expect(dry).toMatchObject({ restaurants: 1, dishes: 3 });
    expect(dry.rejected.join()).toMatch(/Bobbili/);
    expect(await Restaurant.countDocuments({ cityKey: 'visakhapatnam' })).toBe(0); // dry run writes nothing
    await importPartners(file, { log: () => {} });
    invalidateCatalogCache();
    expect(await Restaurant.countDocuments({ cityKey: 'visakhapatnam' })).toBe(1);
    expect(await Restaurant.countDocuments({ cityKey: { $ne: 'visakhapatnam' } })).toBe(before); // nothing else touched
    expect((await Restaurant.findOne({ cityKey: 'visakhapatnam' }).lean())?.provenance).toMatchObject({ official: false });
    // a Visakhapatnam customer now gets the partner's real menu through the normal tools
    const reg = await api().post('/api/auth/register').send({ email: `vizp${Date.now()}@example.com`, password: 'Tandoori42', name: 'Viz', diet: 'veg' });
    const t = reg.body.token;
    await api().post('/api/profile/addresses').set(auth(t)).send({ type: 'home', house: '4', street: 'Sector 4', locality: 'MVP Colony', city: 'Visakhapatnam', pincode: '530017' });
    const uid = await verifyToken(t);
    const g = await runGenieTurn(uid, 'order veg biryani');
    expect(g.toolCalls.map((c) => c.name)).toEqual(expect.arrayContaining(['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order']));
    expect(g.text).toMatch(/TEST Partner Kitchen/);
    expect(g.text).toMatch(/TEST Veg Biryani/);
    const yes = await runGenieTurn(uid, 'yes', { conversationId: g.conversationId });
    expect(yes.text).toMatch(/Order \*\*ord_/);
    expect(await Order.countDocuments({ userId: uid })).toBe(1);
    const cities = (await api().get('/api/meta/cities')).body.cities;
    expect(cities.find((c: any) => c.city === 'Visakhapatnam').restaurants).toBe(1);
  });
});
