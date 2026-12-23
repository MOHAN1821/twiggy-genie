import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const uri = fs.readFileSync(path.join(os.tmpdir(), 'twiggy-test-mongo-uri'), 'utf8').trim();
const dbName = `twiggy_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
const u = new URL(uri);
u.pathname = `/${dbName}`;
process.env.NODE_ENV = 'test';
process.env.MONGODB_URI = u.toString();
process.env.JWT_SECRET = 'test-secret-0123456789-abcdefghijklmnop';
process.env.ORDER_SIM_ENABLED = 'false';
process.env.ORDER_SIM_SPEEDUP = '600';
process.env.LLM_PROVIDER = 'rule-based';
process.env.ADMIN_API_KEY = 'test-admin-key';
process.env.ALLERGEN_UNKNOWN_POLICY = process.env.ALLERGEN_UNKNOWN_POLICY ?? 'acknowledge';
// Location services: tests never call external geocoders / Google APIs
process.env.NOMINATIM_ENABLED = 'false';
// The app serves the organisers' six cities by default. The tests also enable Visakhapatnam through the
// SUPPORTED_CITIES setting, to cover a configured extra city that has only Twiggy Mart / partner menus.
process.env.SUPPORTED_CITIES = 'Visakhapatnam, Bengaluru, Chennai, New Delhi, Mumbai, Hyderabad, Pune';
delete process.env.GOOGLE_MAPS_API_KEY;
