/**
 * Builds tests/fixtures/real-sample.json: a small SUBSET of the real processed dataset
 * (a few restaurants in a few cities, with all their dishes) so tests run without the full import.
 * Nothing is invented here.
 */
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(ROOT, 'data/processed');
const restaurants = JSON.parse(fs.readFileSync(path.join(dir, 'restaurants.json'), 'utf8'));
const dishes = JSON.parse(fs.readFileSync(path.join(dir, 'dishes.json'), 'utf8'));
const datasets = JSON.parse(fs.readFileSync(path.join(dir, 'datasets.json'), 'utf8'));

const byRest = new Map<string, any[]>();
for (const d of dishes) (byRest.get(d.restaurantId) ?? byRest.set(d.restaurantId, []).get(d.restaurantId)!).push(d);

const pick: any[] = [];
const plan: Record<string, number> = { Bengaluru: 8, Mumbai: 6, Hyderabad: 6, Chennai: 6 }; // supported cities only
for (const [city, n] of Object.entries(plan)) {
  const rs = restaurants
    .filter((r: any) => r.city === city && r.dishCount >= 20 && r.dishCount <= 220)
    .sort((a: any, b: any) => {
      const ja = (byRest.get(a.restaurantId) ?? []).filter((d) => d.jain === 'yes').length;
      const jb = (byRest.get(b.restaurantId) ?? []).filter((d) => d.jain === 'yes').length;
      return jb - ja || (b.ratingCount ?? 0) - (a.ratingCount ?? 0) || a.restaurantId.localeCompare(b.restaurantId);
    });
  pick.push(...rs.slice(0, n));
}
const ids = new Set(pick.map((r) => r.restaurantId));
const outDishes = dishes.filter((d: any) => ids.has(d.restaurantId));
fs.writeFileSync(path.join(ROOT, 'tests/fixtures/real-sample.json'), JSON.stringify({ note: 'Subset of the real processed dataset (see docs/DATA_SOURCES.md). Not synthetic.', datasets, restaurants: pick, dishes: outDishes }));
console.log(`fixture: ${pick.length} restaurants, ${outDishes.length} dishes, jain-yes dishes: ${outDishes.filter((d: any) => d.jain === 'yes').length}`);
