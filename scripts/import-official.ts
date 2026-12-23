/**
 * Import the OFFICIAL challenge dataset (JSON or CSV) as Twiggy's ordering catalogue.
 *
 *   npm run dataset:official -- --in data/raw/official            # folder with restaurants + dishes files
 *   npm run dataset:official -- --in data/raw/official/data.json  # one JSON {restaurants:[...], dishes:[...]} or nested menus
 *   add --dry-run to only convert + print the report (no database writes)
 *
 * Writes data/official-processed/{restaurants,dishes,datasets,validation-report}.json, then imports them
 * (replacing any previously imported dataset's records). Field names are auto-detected; see
 * scripts/lib/official-adapter.ts. Prints which fields were detected and which had to be inferred.
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { parse } from 'csv-parse/sync';
import { adaptOfficial } from './lib/official-adapter.js';
import { importProcessed } from './import-dataset.js';
import { Restaurant } from '../backend/src/models/Restaurant.js';
import { Dish } from '../backend/src/models/Dish.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const has = (n: string) => process.argv.includes(`--${n}`);

function readAny(file: string): any {
  const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  if (/\.json$/i.test(file)) return JSON.parse(raw);
  if (/\.jsonl$/i.test(file)) return raw.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  return parse(raw, { columns: true, skip_empty_lines: true, trim: true, relax_column_count: true });
}
const arr = (x: any, keys: string[]): any[] | null => {
  if (Array.isArray(x)) return x;
  for (const k of keys) if (x && Array.isArray(x[k])) return x[k];
  return null;
};

export function loadOfficial(input: string): { restaurants: any[]; dishes: any[]; files: string[] } {
  const stat = fs.statSync(input);
  const files = stat.isDirectory() ? fs.readdirSync(input).filter((f) => /\.(json|jsonl|csv)$/i.test(f)).map((f) => path.join(input, f)) : [input];
  // prefer JSON over CSV when both formats of the same data exist
  const byBase = new Map<string, string>();
  for (const f of files.sort((a, b) => (/\.json/i.test(a) ? -1 : 1) - (/\.json/i.test(b) ? -1 : 1))) {
    const base = path.basename(f).replace(/\.(json|jsonl|csv)$/i, '').toLowerCase();
    if (!byBase.has(base)) byBase.set(base, f);
  }
  let restaurants: any[] = [];
  let dishes: any[] = [];
  const used: string[] = [];
  for (const [base, f] of byBase) {
    if (/intent|eval|test|sample_?quer/.test(base)) continue;
    const data = readAny(f);
    if (/restaurant/.test(base) && !/dish|menu|item/.test(base)) {
      restaurants.push(...(arr(data, ['restaurants', 'data', 'items']) ?? []));
      used.push(f);
    } else if (/dish|menu|item|food/.test(base)) {
      dishes.push(...(arr(data, ['dishes', 'menu', 'items', 'data']) ?? []));
      used.push(f);
    } else if (data && !Array.isArray(data) && (data.restaurants || data.dishes)) {
      restaurants.push(...(data.restaurants ?? []));
      dishes.push(...(data.dishes ?? data.menu_items ?? []));
      used.push(f);
    } else if (Array.isArray(data) && data.length && (data[0].menu || data[0].dishes)) {
      restaurants.push(...data);
      used.push(f);
    }
    else if (!stat.isDirectory() && Array.isArray(data)) {
      // one file passed directly (e.g. data/partners/visakhapatnam.csv): a flat table, one row per dish
      dishes.push(...data);
      used.push(f);
    }
  }
  // Single flat dish table that also carries restaurant columns → derive restaurants from it
  if (!restaurants.length && dishes.length) {
    const seen = new Map<string, any>();
    for (const d of dishes) {
      const g = (ks: string[]) => ks.map((k) => d[k]).find((v) => v !== undefined && v !== '');
      const id = g(['restaurant_id', 'restaurantId', 'rid']);
      const name = g(['restaurant_name', 'restaurantName', 'restaurant']);
      const city = g(['city', 'restaurant_city']);
      const key = String(id ?? `${name}|${city}`);
      if (name && id === undefined) d.restaurant_id = key; // EVERY row of the restaurant points to it (not only the first)
      if (!name || seen.has(key)) continue;
      seen.set(key, {
        restaurant_id: id ?? key, name, city,
        locality: g(['locality', 'area', 'restaurant_area', 'location']),
        latitude: g(['restaurant_lat', 'latitude', 'lat']), longitude: g(['restaurant_lng', 'longitude', 'lng', 'lon']),
        rating: g(['restaurant_rating']), description: g(['restaurant_description']), is_open: g(['restaurant_is_open', 'is_open']),
        opening_hours: g(['opening_hours', 'restaurant_opening_hours', 'hours', 'timings']), cuisine: g(['restaurant_cuisine', 'restaurant_cuisines']),
      });
    }
    restaurants = [...seen.values()];
  }
  return { restaurants, dishes, files: used };
}

async function main() {
  const input = path.resolve(arg('in') ?? path.join(ROOT, 'data/raw/official'));
  if (!fs.existsSync(input)) {
    console.error(`Not found: ${input}\nPut the official files (JSON or CSV) in data/raw/official/ or pass --in <file|folder>.`);
    process.exit(1);
  }
  const { restaurants, dishes, files } = loadOfficial(input);
  console.log(`read ${restaurants.length} restaurant rows and ${dishes.length} dish rows from:\n  ${files.join('\n  ')}`);
  const datasetId = 'india-ai-open-twiggy-official';
  const out = adaptOfficial(restaurants, dishes, { datasetId, sourceName: 'India AI Open — Twiggy challenge dataset (official)', sourceFile: files.map((f) => path.basename(f)).join(', ') });
  const outDir = path.resolve(arg('out') ?? path.join(ROOT, 'data/official-processed'));
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'restaurants.json'), JSON.stringify(out.restaurants));
  fs.writeFileSync(path.join(outDir, 'dishes.json'), JSON.stringify(out.dishes.map(({ inferredFields: _i, ...d }) => d)));
  fs.writeFileSync(
    path.join(outDir, 'datasets.json'),
    JSON.stringify([{ datasetId, sourceName: 'India AI Open — Twiggy challenge dataset (official)', sourceUrl: '', sourceFile: out.report.cities ? files.map((f) => path.basename(f)).join(', ') : '', sourceCommit: '', retrievedAt: new Date().toISOString(), license: 'Provided by the challenge organisers', official: true, restaurants: out.restaurants.length, dishes: out.dishes.length, inferredDishFields: Object.entries(out.report.inferred).filter(([, n]) => (n as number) > 0).map(([k]) => k) }], null, 2),
  );
  fs.writeFileSync(path.join(outDir, 'validation-report.json'), JSON.stringify(out.report, null, 2));
  const { rejected, ...summary } = out.report;
  console.log(JSON.stringify({ ...summary, rejectedCount: rejected.length, rejectedSample: rejected.slice(0, 5) }, null, 2));
  if (has('dry-run')) return;

  const uri = arg('uri') ?? process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/twiggy?replicaSet=rs0';
  await mongoose.connect(uri);
  try {
    // The official catalogue replaces the supplementary one (orders keep their own snapshots).
    if (!has('keep-existing')) {
      const r = await Restaurant.deleteMany({ restaurantId: { $nin: out.restaurants.map((x) => x.restaurantId) } });
      const d = await Dish.deleteMany({ dishId: { $nin: out.dishes.map((x) => x.dishId) } });
      console.log(`removed previous catalogue: ${r.deletedCount} restaurants, ${d.deletedCount} dishes`);
    }
    await importProcessed({ dir: outDir, profile: 'full' });
  } finally {
    await mongoose.disconnect();
  }
}

const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const isMain = !!process.argv[1] && norm(process.argv[1]).replace(/\.ts$/, '') === norm(fileURLToPath(import.meta.url)).replace(/\.ts$/, '');
if (isMain) main().catch((e) => {
  console.error(e);
  process.exit(1);
});
