/**
 * import-dataset.ts — load data/processed/*.json into MongoDB (idempotent upserts).
 *
 * Usage:
 *   npx tsx scripts/import-dataset.ts                 # all real records (default)
 *   npx tsx scripts/import-dataset.ts --profile challenge   # 20 restaurants × 25 dishes per supported city that has source data (Visakhapatnam has none → 0; Kolkata pruned)
 *   npx tsx scripts/import-dataset.ts --dir path/to/processed --uri mongodb://...
 *
 * Nothing is generated: the "challenge" profile only SELECTS a subset of the real records.
 */
import 'dotenv/config';
import { SUPPORTED_CITY_NAMES } from '../backend/src/domain/supportedCities.js';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { Restaurant } from '../backend/src/models/Restaurant.js';
import { Dish } from '../backend/src/models/Dish.js';
import { Dataset } from '../backend/src/models/Dataset.js';
import { canonicaliseCities, cityKey } from '../backend/src/domain/city.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};

/** The brief: "Twiggy, a food delivery app in 6 cities". Override with --cities "A,B,C". */
/** The six supported cities (backend/src/domain/supportedCities.ts). Cities with no rows in the source dataset get none — nothing is invented. */
export const CHALLENGE_CITIES = [...SUPPORTED_CITY_NAMES];

/**
 * Challenge profile: 120 restaurants / 3,000 dishes = 6 cities × 20 restaurants × 25 dishes, chosen from the
 * REAL records (nothing generated). Within a city we prefer well-rated restaurants with enough menu items,
 * skip duplicate outlets of the same chain (so the 20 are distinct brands), and keep each restaurant's
 * most-rated dishes, spread across its menu sections.
 */
/**
 * Challenge profile = the brief's shape: Twiggy operates in 6 cities, 120 restaurants, 3,000 dishes.
 * Cities are chosen from the DATA (the 6 cities with the most restaurants that have real menus), or passed
 * explicitly with --cities "Bengaluru,Mumbai,...". Nothing is generated: this only SELECTS real records.
 */
/**
 * `reserve` = restaurants that come from elsewhere (real partner menus, e.g. Visakhapatnam). The public dataset fills
 * the rest of the target: if a requested city has no source data, its share goes to the cities that do (more REAL
 * restaurants there) — nothing is generated and no city's restaurants are relabelled.
 */
export function selectChallengeSubset(restaurants: any[], dishes: any[], targetRestaurants = 120, targetDishes = 3000, cityList?: string[], reserveIn: number | { restaurants: number; dishes: number } = 0) {
  const reserve = typeof reserveIn === 'number' ? reserveIn : reserveIn.restaurants;
  const reserveDishes = typeof reserveIn === 'number' ? 0 : reserveIn.dishes;
  const mainCount = new Map<string, number>();
  for (const d of dishes) if (!d.isAddOn) mainCount.set(d.restaurantId, (mainCount.get(d.restaurantId) ?? 0) + 1);
  const minDishes = Math.ceil(targetDishes / targetRestaurants);
  const byCity = new Map<string, any[]>();
  for (const r of restaurants) {
    if ((mainCount.get(r.restaurantId) ?? 0) < minDishes) continue; // needs a full menu
    const k = cityKey(r.city);
    const arr = byCity.get(k) ?? [];
    arr.push(r);
    byCity.set(k, arr);
  }
  // prefer restaurants with real ratings and broader menus
  for (const arr of byCity.values()) arr.sort((a, b) => (b.ratingCount ?? 0) - (a.ratingCount ?? 0) || b.dishCount - a.dishCount || a.restaurantId.localeCompare(b.restaurantId));
  let cities: string[];
  if (cityList?.length) {
    cities = cityList.map((c) => cityKey(c)).filter((k) => byCity.has(k));
    const missing = cityList.filter((c) => !byCity.has(cityKey(c)));
    // never fabricated: a supported city without source data simply has no partner restaurants
    if (missing.length) console.warn(`[import] No restaurants with full menus in the source dataset for: ${missing.join(', ')} — none imported (no records are invented).`);
  } else {
    cities = [...byCity.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, 6).map(([k]) => k);
  }
  const fromDataset = Math.max(0, targetRestaurants - reserve);
  // even split over the cities that HAVE data; the first cities get one extra when it doesn't divide evenly
  const quota = (i: number) => Math.floor(fromDataset / cities.length) + (i < fromDataset % cities.length ? 1 : 0);
  const picked: any[] = [];
  for (const [ci, c] of cities.entries()) {
    const perCity = quota(ci);
    // 20 DISTINCT brands per city: first ones that add a new cuisine (variety), then by popularity
    const pool = byCity.get(c)!;
    const brands = new Set<string>();
    const covered = new Set<string>();
    const chosen: any[] = [];
    const brand = (r: any) => String(r.name).toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const pass of [0, 1]) {
      for (const r of pool) {
        if (chosen.length >= perCity) break;
        if (brands.has(brand(r))) continue;
        if (pass === 0 && !(r.cuisines ?? []).some((x: string) => !covered.has(x))) continue;
        chosen.push(r);
        brands.add(brand(r));
        for (const x of r.cuisines ?? []) covered.add(x);
      }
    }
    picked.push(...chosen);
  }
  picked.splice(fromDataset);
  const ids = new Set(picked.map((r) => r.restaurantId));
  const dishesBy = new Map<string, any[]>();
  for (const d of dishes) if (ids.has(d.restaurantId)) (dishesBy.get(d.restaurantId) ?? dishesBy.set(d.restaurantId, []).get(d.restaurantId)!).push(d);
  // dataset dishes = target minus the partner dishes, spread evenly; the remainder goes to the biggest real menus
  const want = Math.max(0, targetDishes - reserveDishes);
  const avail = (r: any) => (dishesBy.get(r.restaurantId) ?? []).filter((d) => !d.isAddOn).length;
  const dishQuota = new Map<string, number>();
  const base = picked.length ? Math.floor(want / picked.length) : 0;
  let left = want;
  for (const r of picked) { const q = Math.min(base, avail(r)); dishQuota.set(r.restaurantId, q); left -= q; }
  const bySize = [...picked].sort((a, b) => avail(b) - avail(a) || a.restaurantId.localeCompare(b.restaurantId));
  while (left > 0) {
    let moved = false;
    for (const r of bySize) {
      if (left <= 0) break;
      if (dishQuota.get(r.restaurantId)! < avail(r)) { dishQuota.set(r.restaurantId, dishQuota.get(r.restaurantId)! + 1); left--; moved = true; }
    }
    if (!moved) break; // not enough real dishes — never padded
  }
  const outDishes: any[] = [];
  for (const r of picked) {
    const perRest = dishQuota.get(r.restaurantId) ?? 0;
    const list = (dishesBy.get(r.restaurantId) ?? []).filter((d) => !d.isAddOn);
    list.sort((a, b) => (b.ratingCount ?? 0) - (a.ratingCount ?? 0) || a.dishId.localeCompare(b.dishId));
    // most-ordered first, at most 6 per menu section, Jain-labelled dishes kept (Jain users need options)
    const out: any[] = [];
    const perSection = new Map<string, number>();
    const take = (d: any) => {
      if (out.length >= perRest || out.includes(d)) return;
      out.push(d);
      perSection.set(d.category, (perSection.get(d.category) ?? 0) + 1);
    };
    for (const d of list) if (d.jain === 'yes' && out.length < Math.min(5, perRest)) take(d);
    for (const d of list) if ((perSection.get(d.category) ?? 0) < 6) take(d);
    for (const d of list) take(d);
    outDishes.push(...out);
  }
  return { restaurants: picked, dishes: outDishes.slice(0, want) };
}

export async function importProcessed(opts: { dir: string; profile: 'full' | 'challenge'; cities?: string[]; log?: (s: string) => void }) {
  const log = opts.log ?? console.log;
  const restaurantsAll = JSON.parse(fs.readFileSync(path.join(opts.dir, 'restaurants.json'), 'utf8'));
  const dishesAll = JSON.parse(fs.readFileSync(path.join(opts.dir, 'dishes.json'), 'utf8'));
  const datasets = JSON.parse(fs.readFileSync(path.join(opts.dir, 'datasets.json'), 'utf8'));
  const reportPath = path.join(opts.dir, 'validation-report.json');
  const report = fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, 'utf8')) : null;

  canonicaliseCities(restaurantsAll, dishesAll);
  let { restaurants, dishes } = { restaurants: restaurantsAll, dishes: dishesAll };
  if (opts.profile === 'challenge') {
    const { countPartners } = await import('./import-partners.js');
    const reserve = await countPartners(path.join(ROOT, 'data/partners'));
    ({ restaurants, dishes } = selectChallengeSubset(restaurantsAll, dishesAll, 120, 3000, opts.cities ?? CHALLENGE_CITIES, reserve));
  }
  // keep restaurant dishCount consistent with what is imported
  const counts = new Map<string, number>();
  for (const d of dishes) counts.set(d.restaurantId, (counts.get(d.restaurantId) ?? 0) + 1);
  restaurants = restaurants.filter((r: any) => counts.get(r.restaurantId));

  await Restaurant.syncIndexes();
  await Dish.syncIndexes();
  await Dataset.syncIndexes();

  const batch = 2000;
  for (let i = 0; i < restaurants.length; i += batch) {
    await Restaurant.bulkWrite(
      restaurants.slice(i, i + batch).map((r: any) => ({
        replaceOne: { filter: { restaurantId: r.restaurantId }, replacement: { ...r, cityKey: cityKey(r.city), dishCount: counts.get(r.restaurantId) ?? r.dishCount }, upsert: true },
      })),
      { ordered: false },
    );
  }
  log(`restaurants upserted: ${restaurants.length}`);
  for (let i = 0; i < dishes.length; i += batch) {
    await Dish.bulkWrite(
      dishes.slice(i, i + batch).map((d: any) => ({
        replaceOne: { filter: { dishId: d.dishId }, replacement: { ...d, cityKey: cityKey(d.city), nameKey: d.name.toLowerCase() }, upsert: true },
      })),
      { ordered: false },
    );
    if ((i / batch) % 10 === 0) log(`dishes: ${Math.min(i + batch, dishes.length)}/${dishes.length}`);
  }
  // Remove records of these datasets that are no longer part of the selected profile
  const datasetIds = datasets.map((d: any) => d.datasetId);
  const keepR = new Set(restaurants.map((r: any) => r.restaurantId));
  const keepD = new Set(dishes.map((d: any) => d.dishId));
  const staleR = (await Restaurant.find({ 'provenance.datasetId': { $in: datasetIds } }).select('restaurantId').lean()).filter((r) => !keepR.has(r.restaurantId)).map((r) => r.restaurantId);
  const staleD = (await Dish.find({ sourceDatasetId: { $in: datasetIds } }).select('dishId').lean()).filter((d) => !keepD.has(d.dishId)).map((d) => d.dishId);
  if (staleR.length) await Restaurant.deleteMany({ restaurantId: { $in: staleR } });
  if (staleD.length) await Dish.deleteMany({ dishId: { $in: staleD } });

  for (const ds of datasets) {
    await Dataset.updateOne(
      { datasetId: ds.datasetId },
      { $set: { ...ds, profile: opts.profile, restaurants: restaurants.length, dishes: dishes.length, report, importedAt: new Date() } },
      { upsert: true },
    );
  }
  const cuisines = ((await Dish.distinct('cuisines')) as string[]).filter(Boolean);
  const cities = await Restaurant.distinct('city');
  const summary = {
    profile: opts.profile,
    restaurantsInDb: await Restaurant.countDocuments(),
    dishesInDb: await Dish.countDocuments(),
    cities: cities.length,
    note: 'totals include Twiggy Mart (city "All India", a grocery store, not a restaurant) and any partner menus imported earlier; run `npm run cities:verify` for the per-city restaurant count',
    distinctCuisines: cuisines.length,
    removedStale: { restaurants: staleR.length, dishes: staleD.length },
  };
  log(JSON.stringify(summary, null, 2));
  return summary;
}

async function main() {
  const uri = arg('uri') ?? process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/twiggy?replicaSet=rs0';
  const dir = path.resolve(arg('dir') ?? path.join(ROOT, 'data/processed'));
  const profile = (arg('profile') ?? process.env.IMPORT_PROFILE ?? 'full') as 'full' | 'challenge';
  if (!fs.existsSync(path.join(dir, 'restaurants.json'))) {
    console.error(`No processed dataset in ${dir}. Run: npm run dataset:fetch && npm run dataset:prepare`);
    process.exit(1);
  }
  await mongoose.connect(uri);
  try {
    const cities = arg('cities')?.split(',').map((c) => c.trim()).filter(Boolean);
    await importProcessed({ dir, profile, cities });
  } finally {
    await mongoose.disconnect();
  }
}

// Run only when executed directly (other scripts import importProcessed)
const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const isMain = !!process.argv[1] && norm(process.argv[1]).replace(/\.ts$/, '') === norm(fileURLToPath(import.meta.url)).replace(/\.ts$/, '');
if (isMain)
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
