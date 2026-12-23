/**
 * export-challenge.ts — writes data/challenge/{restaurants,dishes,datasets}.json: the real records Twiggy serves
 * (20 restaurants × 25 dishes per supported city that has source data), small enough to commit. A fresh clone seeds
 * from it with:  npm run dataset:import -- --dir data/challenge
 * Nothing is generated: it is the same selection as `dataset:import --profile challenge`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicaliseCities } from '../backend/src/domain/city.js';
import { CHALLENGE_CITIES, selectChallengeSubset } from './import-dataset.js';
import { countPartners } from './import-partners.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(ROOT, 'data/processed');
const out = path.join(ROOT, 'data/challenge');
const restaurants = JSON.parse(fs.readFileSync(path.join(src, 'restaurants.json'), 'utf8'));
const dishes = JSON.parse(fs.readFileSync(path.join(src, 'dishes.json'), 'utf8'));
canonicaliseCities(restaurants, dishes);
// 120 in total: real partner restaurants (data/partners, e.g. Visakhapatnam) + the public dataset for the rest
const reserve = await countPartners(path.join(ROOT, 'data/partners'));
const sel = selectChallengeSubset(restaurants, dishes, 120, 3000, CHALLENGE_CITIES, reserve);
const keep = new Set(sel.dishes.map((d: any) => d.restaurantId));
const rs = sel.restaurants.filter((r: any) => keep.has(r.restaurantId));
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'restaurants.json'), JSON.stringify(rs));
fs.writeFileSync(path.join(out, 'dishes.json'), JSON.stringify(sel.dishes));
fs.copyFileSync(path.join(src, 'datasets.json'), path.join(out, 'datasets.json'));
const byCity: Record<string, number> = {};
for (const r of rs) byCity[r.city] = (byCity[r.city] ?? 0) + 1;
console.log(`partner menus (data/partners): ${reserve.restaurants} restaurants, ${reserve.dishes} dishes`);
console.log(`data/challenge: ${rs.length} restaurants, ${sel.dishes.length} dishes`, byCity);
