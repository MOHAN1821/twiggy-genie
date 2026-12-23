/**
 * import-partners.ts — ADD real partner restaurant menus (CSV/JSON, one row per dish) to Twiggy's catalogue without
 * touching any other data. For cities with no public data (e.g. Visakhapatnam). Records are marked partner-supplied.
 *
 *   npm run partners:import -- --in data/partners/visakhapatnam.csv [--dry-run]
 *
 * Restaurants outside the served cities (SUPPORTED_CITIES) are rejected. Prices, names and menus come only from the
 * file; spice/allergens that are missing are inferred from the dish name and marked inferred (unknown = unverified).
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { loadOfficial } from './import-official.js';
import { adaptOfficial } from './lib/official-adapter.js';
import { Restaurant } from '../backend/src/models/Restaurant.js';
import { Dish } from '../backend/src/models/Dish.js';
import { cityKey } from '../backend/src/domain/city.js';
import { supportedCity, supportedCityList } from '../backend/src/domain/supportedCities.js';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

/** A partner CSV/JSON file, or a folder of them (TEMPLATE.csv is skipped). */
export function partnerFiles(input: string): string[] {
  if (!fs.existsSync(input)) return [];
  if (!fs.statSync(input).isDirectory()) return [input];
  return fs.readdirSync(input).filter((f) => /\.(csv|json)$/i.test(f) && !/^template/i.test(f)).map((f) => path.join(input, f));
}

/** How many served-city partner restaurants the files hold (so the public dataset fills only the remaining slots). */
export async function countPartnerRestaurants(input: string): Promise<number> {
  return (await countPartners(input)).restaurants;
}

/** Restaurants AND dishes the partner files hold, so the dataset tops the catalogue up to exactly 120 / 3,000. */
export async function countPartners(input: string): Promise<{ restaurants: number; dishes: number }> {
  const n = { restaurants: 0, dishes: 0 };
  for (const f of partnerFiles(input)) {
    const r = await importPartners(f, { dryRun: true, log: () => {} });
    n.restaurants += r.restaurants;
    n.dishes += r.dishes;
  }
  return n;
}

export async function importPartners(input: string, opts: { dryRun?: boolean; log?: (s: string) => void } = {}): Promise<{ restaurants: number; dishes: number; rejected: string[] }> {
  const log = opts.log ?? console.log;
  if (fs.existsSync(input) && fs.statSync(input).isDirectory()) {
    const tot = { restaurants: 0, dishes: 0, rejected: [] as string[] };
    for (const f of partnerFiles(input)) {
      log(`— ${path.basename(f)}`);
      const r = await importPartners(f, opts);
      tot.restaurants += r.restaurants;
      tot.dishes += r.dishes;
      tot.rejected.push(...r.rejected);
    }
    return tot;
  }
  const file = input;
  const { restaurants: rIn, dishes: dIn } = loadOfficial(file);
  const out = adaptOfficial(rIn, dIn, { datasetId: 'twiggy-partners', sourceName: 'Partner-supplied menu (Twiggy)', sourceFile: path.basename(file) });
  const rejected: string[] = [];
  const restaurants = out.restaurants.filter((r: any) => {
    const sc = supportedCity(r.city);
    if (!sc) {
      rejected.push(`${r.name} (${r.city}) — not a served city (${supportedCityList()})`);
      return false;
    }
    r.city = sc.city;
    r.state = r.state || sc.state;
    r.provenance = { ...(r.provenance ?? {}), official: false, license: 'Supplied by the restaurant partner' };
    return true;
  });
  const keep = new Set(restaurants.map((r: any) => r.restaurantId));
  const byId = new Map(restaurants.map((r: any) => [r.restaurantId, r]));
  const dishes = out.dishes.filter((d: any) => keep.has(d.restaurantId)).map(({ inferredFields: _i, ...d }: any) => ({ ...d, city: (byId.get(d.restaurantId) as any).city }));
  const counts = new Map<string, number>();
  for (const d of dishes) counts.set(d.restaurantId, (counts.get(d.restaurantId) ?? 0) + 1);
  const byCity: Record<string, number> = {};
  for (const r of restaurants) byCity[r.city] = (byCity[r.city] ?? 0) + 1;
  log(`partners: ${restaurants.length} restaurants, ${dishes.length} dishes ${JSON.stringify(byCity)}; rejected rows: ${out.report.rejected.length}; rejected restaurants: ${rejected.length}`);
  for (const x of rejected) log(`  rejected: ${x}`);
  for (const x of out.report.rejected.slice(0, 10)) log(`  rejected ${x.kind}: ${x.reason}`);
  log(`  inferred (not in the file): ${JSON.stringify(out.report.inferred)}`);
  if (opts.dryRun) return { restaurants: restaurants.length, dishes: dishes.length, rejected };
  for (const r of restaurants) {
    await Restaurant.replaceOne({ restaurantId: r.restaurantId }, { ...r, cityKey: cityKey(r.city), dishCount: counts.get(r.restaurantId) ?? 0 }, { upsert: true });
  }
  if (dishes.length) {
    await Dish.bulkWrite(dishes.map((d: any) => ({ replaceOne: { filter: { dishId: d.dishId }, replacement: { ...d, cityKey: cityKey(d.city), nameKey: String(d.name).toLowerCase() }, upsert: true } })), { ordered: false });
  }
  return { restaurants: restaurants.length, dishes: dishes.length, rejected };
}

const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const isMain = !!process.argv[1] && norm(process.argv[1]).replace(/\.ts$/, '') === norm(fileURLToPath(import.meta.url)).replace(/\.ts$/, '');
if (isMain) {
  const file = arg('in');
  if (!file || !fs.existsSync(file) || !partnerFiles(file).length) {
    console.error('Usage: npm run partners:import -- --in data/partners/<city>.csv [--dry-run]   (see data/partners/README.md)');
    process.exit(1);
  }
  const dry = process.argv.includes('--dry-run');
  (async () => {
    if (!dry) await mongoose.connect(process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/twiggy?replicaSet=rs0');
    try {
      await importPartners(path.resolve(file), { dryRun: dry });
      if (!dry) console.log('Imported. Restart the backend (or wait 10 min for the catalogue cache) and run npm run cities:verify.');
    } finally {
      if (!dry) await mongoose.disconnect();
    }
  })().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
