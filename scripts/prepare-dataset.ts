/**
 * prepare-dataset.ts
 *
 * data/raw/swiggy_data.csv  ->  data/processed/{restaurants,dishes}.json + validation-report.json
 *
 * Steps
 *  1. Parse CSV (real records only — nothing is generated here).
 *  2. Validate each row: required fields, numeric price > 0, rating range.
 *  3. Build stable IDs (source has no IDs): rst_<sha1(city|name|locality)>, dsh_<sha1(rst|name|section|price)>.
 *  4. De-duplicate: exact duplicates, and the same dish+price listed in several menu
 *     sections (e.g. also under "Recommended") — we keep the most specific section.
 *  5. Infer diet / Jain / allergens / spice / cuisine / prep time with the transparent
 *     rules in backend/src/domain/classify.ts and record that they are inferred.
 *  6. Treat rating=4.4 with ratingCount=0 as "no rating" (source imputes 4.4 for unrated rows).
 *  7. Emit a validation report including the exact cuisine/food-style counts.
 *
 * Usage: npx tsx scripts/prepare-dataset.ts [--in data/raw/swiggy_data.csv]
 *        npx tsx scripts/prepare-dataset.ts --in data/raw/official/dishes.csv --map data/raw/official/column-map.json
 *
 * --map lets you plug in ANOTHER dataset (e.g. the official challenge files) without code changes:
 * a JSON object mapping our field names to the source column names. Required: city, restaurantName,
 * dishName, price. Optional: state, imageUrl (https only), locality, category, rating, ratingCount, restaurantId, dishId,
 * cuisine, isVeg, allergens (";"/","-separated), spiceLevel (0-3). Source IDs are PRESERVED when mapped,
 * source veg flags/allergens/spice/cuisine are used when present (combined fail-closed with our inference).
 * JSON input (array of records) is also accepted when --in ends with .json.
 */
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parse } from 'csv-parse/sync';
import {
  classifyAllergens,
  classifyCuisines,
  classifyDiet,
  classifyJain,
  classifySpice,
  estimatePrepMinutes,
  normalizeAllergen,
  sanitizeText,
} from '../backend/src/domain/classify.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argIn = process.argv.indexOf('--in');
const IN = argIn > -1 ? process.argv[argIn + 1] : path.join(ROOT, 'data/raw/swiggy_data.csv');
const argOut = process.argv.indexOf('--out');
const OUT_DIR = argOut > -1 ? path.resolve(process.argv[argOut + 1]) : path.join(ROOT, 'data/processed');

export const DATASET_ID = 'swiggy-github-bhartikoli0105-9f82d5c';
const sha = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);
const key = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

// Condiments / extras are real menu rows but not "food" on their own: flagged so agents never pick them as a meal.
const ADDON = /\b(ketchup|sauce sachet|sachet|dip|dips|cutlery|extra|add on|add-on|addon|papad|water|kinley|bisleri|mayonnaise|mayo|chutney|onion salad|green chutney|carry bag|packaging|spice mix|seasoning|sprinkle|sprinkler|oregano|chilli flakes|sauce|salt|lemon wedge|pickle|achar)\b/i;
const ADDON_SECTION = /^(add ?ons?|extras?|extra .*|condiments|dips|sides and dips|sauces?|.*\bdips?\b.*|accompaniment add ?ons?)$/i;

const argMap = process.argv.indexOf('--map');
const MAP: Record<string, string> = argMap > -1 ? JSON.parse(fs.readFileSync(process.argv[argMap + 1], 'utf8')) : {
  state: 'State', city: 'City', restaurantName: 'Restaurant Name', locality: 'Location', category: 'Category', dishName: 'Dish Name', price: 'Price (INR)', rating: 'Rating', ratingCount: 'Rating Count',
};
const col = (r: Record<string, any>, k: string) => (MAP[k] ? r[MAP[k]] : undefined);

interface Row {
  State: string;
  City: string;
  'Restaurant Name': string;
  Location: string;
  Category: string;
  'Dish Name': string;
  'Price (INR)': string;
  Rating: string;
  'Rating Count': string;
}

function main() {
  if (!fs.existsSync(IN)) {
    console.error(`Input not found: ${IN}\nRun "npm run dataset:fetch" first (see docs/DATA_SOURCES.md).`);
    process.exit(1);
  }
  const metaPath = path.join(path.dirname(IN), 'source-meta.json');
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : { name: 'unknown', url: IN };

  const rawRows: Record<string, any>[] = IN.endsWith('.json') ? JSON.parse(fs.readFileSync(IN, 'utf8')) : (parse(fs.readFileSync(IN), { columns: true, skip_empty_lines: true, trim: true }) as any[]);
  // Normalise any source schema onto the internal row shape via the column map
  const rows = rawRows.map((r) => ({
    State: col(r, 'state') ?? '', City: col(r, 'city') ?? '', 'Restaurant Name': col(r, 'restaurantName') ?? '', Location: col(r, 'locality') ?? '',
    Category: col(r, 'category') ?? '', 'Dish Name': col(r, 'dishName') ?? '', 'Price (INR)': String(col(r, 'price') ?? ''), Rating: String(col(r, 'rating') ?? ''),
    'Rating Count': String(col(r, 'ratingCount') ?? ''),
    _restaurantId: col(r, 'restaurantId'), _dishId: col(r, 'dishId'), _cuisine: col(r, 'cuisine'), _isVeg: col(r, 'isVeg'), _allergens: col(r, 'allergens'), _spice: col(r, 'spiceLevel'), _image: col(r, 'imageUrl'),
  })) as Array<Row & Record<string, any>>;
  const report = {
    generatedAt: new Date().toISOString(),
    source: { name: meta.name, repo: meta.repo, url: meta.url, commit: meta.commit, retrievedAt: meta.retrievedAt, license: meta.license },
    officialChallengeDataset: false,
    note: 'SUPPLEMENTARY real public dataset; NOT the official India AI Open dataset (which was not available).',
    rowsRead: rows.length,
    rowsRejected: 0,
    rejectReasons: {} as Record<string, number>,
    exactDuplicatesRemoved: 0,
    crossSectionDuplicatesRemoved: 0,
    unratedRowsNormalisedToNull: 0,
    priceOutliersFlagged: 0,
    restaurants: 0,
    dishes: 0,
    addOnItems: 0,
    cities: [] as Array<{ city: string; state: string; restaurants: number; dishes: number }>,
    distinctMenuSections: 0,
    cuisine: {
      sourceHasCuisineColumn: false,
      method: 'Derived from dish names + menu-section names using keyword rules in backend/src/domain/classify.ts (CUISINE_RULES). Not a source field.',
      distinctCuisineCount: 0,
      cuisines: [] as Array<{ cuisine: string; dishes: number; restaurants: number }>,
      dishesWithoutCuisineTag: 0,
    },
    diet: {} as Record<string, number>,
    jain: {} as Record<string, number>,
    spice: {} as Record<string, number>,
    inferredFields: ['diet', 'jain', 'allergens', 'spiceLevel', 'cuisines', 'prepTimeMinutes', 'restaurant.rating (rating-count weighted mean of rated dishes)'],
    unavailableInSource: ['opening hours', 'stock status', 'geo-coordinates', 'ingredients', 'allergen declarations', 'descriptions', 'delivery fee'],
  };
  const reject = (why: string) => {
    report.rowsRejected++;
    report.rejectReasons[why] = (report.rejectReasons[why] ?? 0) + 1;
  };

  type R = {
    restaurantId: string; name: string; city: string; state: string; locality: string; imageUrl?: string | null;
    dishes: Map<string, any>; sections: Set<string>;
  };
  const restaurants = new Map<string, R>();
  const seenExact = new Set<string>();
  const sections = new Set<string>();

  for (const r of rows) {
    const city = sanitizeText(r.City, 60);
    const state = sanitizeText(r.State, 60);
    const rname = sanitizeText(r['Restaurant Name'], 120);
    const locality = sanitizeText(r.Location, 80);
    const section = sanitizeText(r.Category, 80);
    const dname = sanitizeText(r['Dish Name'], 160);
    const price = Number(r['Price (INR)']);
    let rating: number | null = r.Rating === '' ? null : Number(r.Rating);
    const ratingCount = Number(r['Rating Count'] || 0);

    if (!city || !rname) { reject('missing restaurant fields'); continue; }
    if (!dname) { reject('missing dish name'); continue; }
    if (!Number.isFinite(price) || price <= 0) { reject('invalid price'); continue; }
    if (rating !== null && (!Number.isFinite(rating) || rating < 0 || rating > 5)) rating = null;
    if (!Number.isFinite(ratingCount) || ratingCount <= 0) {
      if (rating !== null) report.unratedRowsNormalisedToNull++;
      rating = null;
    }

    const exactKey = [city, rname, locality, section, dname, price].map((x) => key(String(x))).join('|');
    if (seenExact.has(exactKey)) { report.exactDuplicatesRemoved++; continue; }
    seenExact.add(exactKey);
    sections.add(key(section));

    const rKey = `${key(city)}|${key(rname)}|${key(locality)}`;
    const restaurantId = r._restaurantId ? String(r._restaurantId) : `rst_${sha(rKey)}`;
    let rest = restaurants.get(restaurantId);
    if (!rest) {
      rest = { restaurantId, name: rname, city, state, locality, dishes: new Map(), sections: new Set(), imageUrl: /^https:\/\/\S+$/.test(String(r._image ?? '')) ? String(r._image) : null };
      restaurants.set(restaurantId, rest);
    }
    rest.sections.add(section);

    const dupKey = `${key(dname)}|${price}`;
    const existing = rest.dishes.get(dupKey);
    if (existing) {
      report.crossSectionDuplicatesRemoved++;
      // prefer a specific section over generic "Recommended"/deal sections
      if (/recommended|deal|dotd|newly launched|bestseller/i.test(existing.category) && !/recommended|deal|dotd|newly launched|bestseller/i.test(section)) {
        existing.category = section;
      }
      existing.ratingCount = Math.max(existing.ratingCount, ratingCount > 0 ? ratingCount : 0);
      if (existing.rating === null && rating !== null) existing.rating = rating;
      continue;
    }
    if (price > 5000) report.priceOutliersFlagged++;
    rest.dishes.set(dupKey, { name: dname, category: section, price, rating, ratingCount: ratingCount > 0 ? ratingCount : 0, src: { id: r._dishId, cuisine: r._cuisine, isVeg: r._isVeg, allergens: r._allergens, spice: r._spice } });
  }

  const outRestaurants: any[] = [];
  const outDishes: any[] = [];
  const cuisineDishCount = new Map<string, number>();
  const cuisineRestCount = new Map<string, number>();
  const cityAgg = new Map<string, { city: string; state: string; restaurants: number; dishes: number }>();
  const provenance = {
    datasetId: DATASET_ID,
    sourceName: meta.name,
    sourceUrl: meta.repo ?? meta.url,
    sourceFile: meta.file,
    sourceCommit: meta.commit,
    retrievedAt: meta.retrievedAt,
    license: meta.license,
    official: false,
  };

  for (const rest of restaurants.values()) {
    const dishes: any[] = [];
    const restCuisineCounts = new Map<string, number>();
    for (const d of rest.dishes.values()) {
      const dietRes = classifyDiet(d.name, d.category);
      // Source-provided veg flag: combine fail-closed with our inference
      if (d.src?.isVeg !== undefined && d.src.isVeg !== '') {
        const srcVeg = ['1', 'true', 'yes', 'veg', 'y'].includes(String(d.src.isVeg).toLowerCase());
        if (srcVeg && dietRes.diet !== 'veg') dietRes.diet = 'unknown';
        if (!srcVeg && dietRes.diet === 'veg') dietRes.diet = 'nonveg';
        dietRes.reason = `source flag (${srcVeg ? 'veg' : 'non-veg'}) + name inference`;
      }
      const cuisines = d.src?.cuisine ? [...new Set([...String(d.src.cuisine).split(/[,;|]/).map((x: string) => x.trim()).filter(Boolean), ...classifyCuisines(d.name, d.category)])] : classifyCuisines(d.name, d.category);
      const isAddOn = (d.price < 80 && ADDON.test(d.name)) || (d.price < 120 && ADDON_SECTION.test(d.category.trim()));
      const dishId = d.src?.id ? String(d.src.id) : `dsh_${sha(`${rest.restaurantId}|${key(d.name)}|${key(d.category)}|${d.price}`)}`;
      const allergens = classifyAllergens(d.name, d.category);
      if (d.src?.allergens) for (const a of String(d.src.allergens).split(/[,;|]/)) { const k = normalizeAllergen(a); if (k) allergens[k] = 'contains'; }
      const spiceSrc = d.src?.spice !== undefined && d.src.spice !== '' ? Number(d.src.spice) : NaN;
      const dish = {
        dishId,
        restaurantId: rest.restaurantId,
        name: d.name,
        category: d.category,
        price: Math.round(d.price * 100) / 100,
        rating: d.rating,
        ratingCount: d.ratingCount,
        diet: dietRes.diet,
        dietReason: dietRes.reason,
        jain: classifyJain(d.name, d.category, dietRes.diet),
        allergens,
        spiceLevel: Number.isFinite(spiceSrc) ? Math.max(0, Math.min(3, Math.round(spiceSrc))) : classifySpice(d.name, d.category),
        cuisines,
        prepTimeMinutes: estimatePrepMinutes(cuisines),
        isAddOn,
        inStock: true,
        description: null,
        city: rest.city,
        sourceDatasetId: DATASET_ID,
      };
      if (isAddOn) report.addOnItems++;
      report.diet[dish.diet] = (report.diet[dish.diet] ?? 0) + 1;
      report.jain[dish.jain] = (report.jain[dish.jain] ?? 0) + 1;
      report.spice[String(dish.spiceLevel)] = (report.spice[String(dish.spiceLevel)] ?? 0) + 1;
      if (!cuisines.length) report.cuisine.dishesWithoutCuisineTag++;
      for (const c of cuisines) {
        cuisineDishCount.set(c, (cuisineDishCount.get(c) ?? 0) + 1);
        restCuisineCounts.set(c, (restCuisineCounts.get(c) ?? 0) + 1);
      }
      dishes.push(dish);
    }
    if (!dishes.length) continue;

    // Restaurant cuisines: tags covering >= 10% of its dishes (min 2 dishes), else its top tag.
    const sorted = [...restCuisineCounts.entries()].sort((a, b) => b[1] - a[1]);
    let cuisines = sorted.filter(([, n]) => n >= 2 && n / dishes.length >= 0.1).map(([c]) => c).slice(0, 6);
    if (!cuisines.length && sorted.length) cuisines = [sorted[0][0]];
    for (const c of cuisines) cuisineRestCount.set(c, (cuisineRestCount.get(c) ?? 0) + 1);

    const rated = dishes.filter((d) => d.rating !== null && d.ratingCount > 0);
    const totalVotes = rated.reduce((s, d) => s + d.ratingCount, 0);
    const rating = totalVotes > 0 ? Math.round((rated.reduce((s, d) => s + d.rating * d.ratingCount, 0) / totalVotes) * 10) / 10 : null;
    const mainPrices = dishes.filter((d) => !d.isAddOn).map((d) => d.price).sort((a, b) => a - b);
    const median = mainPrices.length ? mainPrices[Math.floor(mainPrices.length / 2)] : null;
    const preps = dishes.map((d) => d.prepTimeMinutes).sort((a, b) => a - b);

    outRestaurants.push({
      restaurantId: rest.restaurantId,
      name: rest.name,
      city: rest.city,
      state: rest.state,
      locality: rest.locality,
      cuisines,
      rating,
      ratingCount: totalVotes,
      medianDishPrice: median,
      dishCount: dishes.length,
      prepTimeMinutes: preps[Math.floor(preps.length / 2)],
      vegOnly: dishes.every((d) => d.diet === 'veg'),
      isOpen: true,
      openingHours: null,
      coordinates: null,
      description: null,
      imageUrl: rest.imageUrl ?? null, // only from the source dataset (optional `imageUrl` column) — never generated
      menuSections: [...rest.sections].slice(0, 80),
      provenance: { ...provenance, inferredFields: ['cuisines', 'rating', 'prepTimeMinutes', 'vegOnly'] },
    });
    outDishes.push(...dishes);
    const ca = cityAgg.get(rest.city) ?? { city: rest.city, state: rest.state, restaurants: 0, dishes: 0 };
    ca.restaurants++;
    ca.dishes += dishes.length;
    cityAgg.set(rest.city, ca);
  }

  report.restaurants = outRestaurants.length;
  report.dishes = outDishes.length;
  report.distinctMenuSections = sections.size;
  report.cities = [...cityAgg.values()].sort((a, b) => a.city.localeCompare(b.city));
  report.cuisine.cuisines = [...cuisineDishCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([cuisine, dishes]) => ({ cuisine, dishes, restaurants: cuisineRestCount.get(cuisine) ?? 0 }));
  report.cuisine.distinctCuisineCount = report.cuisine.cuisines.length;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'restaurants.json'), JSON.stringify(outRestaurants));
  fs.writeFileSync(path.join(OUT_DIR, 'dishes.json'), JSON.stringify(outDishes));
  fs.writeFileSync(path.join(OUT_DIR, 'datasets.json'), JSON.stringify([{ ...provenance, restaurants: outRestaurants.length, dishes: outDishes.length, inferredDishFields: ['diet', 'jain', 'allergens', 'spiceLevel', 'cuisines', 'prepTimeMinutes'] }], null, 2));
  fs.writeFileSync(path.join(OUT_DIR, 'validation-report.json'), JSON.stringify(report, null, 2));

  console.log(`Rows read: ${report.rowsRead}  rejected: ${report.rowsRejected}  exact dups: ${report.exactDuplicatesRemoved}  cross-section dups: ${report.crossSectionDuplicatesRemoved}`);
  console.log(`Restaurants: ${report.restaurants}  Dishes: ${report.dishes}  Cities: ${report.cities.length}`);
  console.log(`Distinct derived cuisines/food styles: ${report.cuisine.distinctCuisineCount}  (menu sections in source: ${report.distinctMenuSections})`);
  console.log('Diet:', report.diet, 'Jain:', report.jain, 'Spice:', report.spice);
}

main();
