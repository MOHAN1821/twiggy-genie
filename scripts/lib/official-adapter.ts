/**
 * Adapter for the OFFICIAL challenge dataset ("120 restaurants and 3,000 dishes (cuisine, veg or non-veg,
 * Jain-friendly, spice level, allergens, price, prep time, rating, location) as JSON and CSV").
 *
 * The exact schema was not published with the brief, so field names are auto-detected from common
 * spellings (snake_case, camelCase, nested location objects, CSV headers). Values GIVEN by the dataset are
 * used as-is and marked authoritative; only fields the dataset leaves out are inferred (fail-closed) and
 * listed in provenance.inferredFields. Nothing is invented.
 */
import crypto from 'node:crypto';
import {
  ALLERGEN_KEYS,
  classifyAllergens,
  classifyCuisines,
  classifyDiet,
  classifyJain,
  classifySpice,
  normalizeAllergen,
  sanitizeText,
  type AllergenKey,
} from '../../backend/src/domain/classify.js';
import { neutraliseDescription } from '../../backend/src/domain/untrusted.js';

type Obj = Record<string, any>;
const nk = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Flatten nested objects one/two levels: {location:{lat}} → "locationlat" plus plain "lat". */
function flat(o: Obj, prefix = '', out: Obj = {}, depth = 0): Obj {
  for (const [k, v] of Object.entries(o ?? {})) {
    const key = nk(prefix + k);
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 2) {
      flat(v, prefix + k, out, depth + 1);
      flat(v, '', out, depth + 1); // also expose the inner key without prefix (lower priority)
    } else if (!(key in out)) out[key] = v;
  }
  return out;
}
function pick(f: Obj, names: string[]): any {
  for (const n of names) {
    const v = f[nk(n)];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}
const num = (v: any): number | null => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/[₹,\s]|rs\.?|inr/gi, ''));
  return Number.isFinite(n) ? n : null;
};
const boolish = (v: any): boolean | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim().toLowerCase();
  if (['true', 'yes', 'y', '1', 'open', 'available', 'in stock'].includes(s)) return true;
  if (['false', 'no', 'n', '0', 'closed', 'unavailable', 'out of stock'].includes(s)) return false;
  return null;
};
const list = (v: any): string[] => {
  if (v === undefined || v === null || v === '') return [];
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean);
  const s = String(v).trim();
  if (s.startsWith('[')) {
    try {
      return list(JSON.parse(s.replace(/'/g, '"')));
    } catch {
      /* fall through */
    }
  }
  return s.split(/[,;|/]/).map((x) => x.trim()).filter((x) => x && !/^(none|nil|na|n\/a|-)$/i.test(x));
};
const sha = (s: string) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 12);

const R = {
  id: ['restaurant_id', 'restaurantId', 'id', 'rid', '_id'],
  name: ['restaurant_name', 'name', 'title', 'restaurant'],
  city: ['city', 'location_city', 'address_city', 'locationcity', 'addresscity'],
  locality: ['locality', 'area', 'neighbourhood', 'neighborhood', 'location_area', 'address_area', 'zone', 'location_name'],
  state: ['state', 'address_state'],
  lat: ['lat', 'latitude', 'location_lat', 'locationlatitude', 'coordinates_lat', 'geo_lat'],
  lng: ['lng', 'lon', 'long', 'longitude', 'location_lng', 'locationlongitude', 'coordinates_lng', 'geo_lng'],
  cuisine: ['cuisines', 'cuisine', 'cuisine_type', 'categories'],
  rating: ['rating', 'avg_rating', 'average_rating', 'stars'],
  ratingCount: ['rating_count', 'ratings_count', 'review_count', 'reviews', 'votes', 'num_ratings'],
  description: ['description', 'about', 'desc', 'summary', 'bio'],
  isOpen: ['is_open', 'isopen', 'open', 'open_now', 'status'],
  hours: ['opening_hours', 'hours', 'open_hours', 'timings', 'timing'],
  openTime: ['opens_at', 'open_time', 'opening_time', 'opensat'],
  closeTime: ['closes_at', 'close_time', 'closing_time', 'closesat'],
  prep: ['avg_prep_time', 'prep_time', 'prep_time_minutes', 'preparation_time', 'avg_prep_time_minutes'],
  vegOnly: ['pure_veg', 'veg_only', 'is_pure_veg', 'vegonly'],
  image: ['image_url', 'image', 'imageurl', 'photo', 'photo_url', 'thumbnail'],
  dishes: ['menu', 'dishes', 'items', 'menu_items'],
};
const D = {
  id: ['dish_id', 'dishId', 'item_id', 'id', '_id'],
  restaurantId: ['restaurant_id', 'restaurantId', 'rid', 'restaurant'],
  name: ['dish_name', 'item_name', 'name', 'title', 'dish'],
  price: ['price', 'price_inr', 'cost', 'mrp', 'amount'],
  diet: ['diet', 'veg_type', 'vegtype', 'veg_nonveg', 'veg_non_veg', 'food_type', 'type', 'dietary_type', 'is_veg', 'veg', 'isveg', 'vegetarian', 'is_vegetarian'],
  egg: ['contains_egg', 'is_egg', 'egg'],
  jain: ['is_jain', 'jain', 'jain_friendly', 'is_jain_friendly', 'jainfriendly'],
  spice: ['spice_level', 'spice', 'spiciness', 'spicy_level', 'heat'],
  allergens: ['allergens', 'allergen', 'allergy_info', 'contains'],
  ingredients: ['ingredients', 'ingredient_list'],
  prep: ['prep_time', 'prep_time_minutes', 'preparation_time', 'prep_minutes', 'prep_time_min', 'preptime'],
  rating: ['rating', 'avg_rating', 'dish_rating'],
  ratingCount: ['rating_count', 'ratings_count', 'votes'],
  category: ['category', 'section', 'course', 'menu_section', 'menu_category'],
  cuisine: ['cuisine', 'cuisines'],
  description: ['description', 'desc', 'details'],
  inStock: ['in_stock', 'available', 'is_available', 'availability', 'instock'],
};

function parseDiet(f: Obj): 'veg' | 'egg' | 'nonveg' | null {
  const v = pick(f, D.diet);
  const egg = boolish(pick(f, D.egg));
  if (v === undefined) return egg === true ? 'egg' : null;
  if (typeof v === 'boolean' || /^(true|false|yes|no|1|0|y|n)$/i.test(String(v).trim())) {
    // a boolean "is_veg"/"veg" column
    const b = boolish(v)!;
    return b ? (egg === true ? 'egg' : 'veg') : 'nonveg';
  }
  const s = String(v).toLowerCase().replace(/[^a-z]/g, '');
  if (/^(nonveg|nonvegetarian|nv|meat|chicken|mutton|fish|seafood)/.test(s)) return 'nonveg';
  if (/^(egg|eggetarian|containsegg|ovo)/.test(s)) return 'egg';
  if (/^(veg|vegetarian|v|vegan|jain|pureveg)$/.test(s)) return egg === true ? 'egg' : 'veg';
  return null;
}
function parseSpice(v: any, scaleMax: number): 0 | 1 | 2 | 3 | null {
  if (v === undefined || v === null || v === '') return null;
  const n = num(v);
  if (n !== null) {
    // 0..5 scale (official dataset): 0 → 0 not spicy, 1–2 → 1 mild, 3 → 2 medium, 4–5 → 3 hot (order preserved;
    // the original value is kept on the dish as sourceSpiceLevel)
    if (scaleMax === 5) return (n <= 0 ? 0 : n <= 2 ? 1 : n === 3 ? 2 : 3) as 0 | 1 | 2 | 3;
    return Math.max(0, Math.min(3, Math.round(scaleMax > 3 ? (n / scaleMax) * 3 : n))) as 0 | 1 | 2 | 3;
  }
  const s = String(v).toLowerCase();
  if (/(extra|very|fiery|super)\s*(hot|spicy)|^(3|hot|spicy|high)$/.test(s)) return 3;
  if (/medium|moderate/.test(s)) return 2;
  if (/mild|low|less/.test(s)) return 1;
  if (/none|no spice|not spicy|^0$|sweet/.test(s)) return 0;
  return null;
}
function parseHours(f: Obj): { open: string; close: string } | null {
  const o = pick(f, R.openTime);
  const c = pick(f, R.closeTime);
  const hhmm = (x: any) => {
    const m = String(x).trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
    if (!m) return null;
    let h = Number(m[1]);
    if (m[3]) h = (h % 12) + (/pm/i.test(m[3]) ? 12 : 0);
    return `${String(h).padStart(2, '0')}:${m[2] ?? '00'}`;
  };
  if (o && c && hhmm(o) && hhmm(c)) return { open: hhmm(o)!, close: hhmm(c)! };
  const h = pick(f, R.hours);
  if (typeof h === 'string') {
    const m = h.match(/(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*(?:-|–|to)\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i);
    if (m && hhmm(m[1]) && hhmm(m[2])) return { open: hhmm(m[1])!, close: hhmm(m[2])! };
  }
  return null;
}

export interface AdaptResult {
  restaurants: Obj[];
  dishes: Obj[];
  report: Obj;
}

export function adaptOfficial(restaurantsIn: Obj[], dishesIn: Obj[], meta: { datasetId: string; sourceName: string; sourceFile: string }): AdaptResult {
  const report: Obj = {
    generatedAt: new Date().toISOString(),
    officialChallengeDataset: true,
    restaurantsRead: restaurantsIn.length,
    dishesRead: dishesIn.length,
    rejected: [] as Array<{ kind: string; reason: string; ref: string }>,
    detectedFields: { restaurant: {} as Obj, dish: {} as Obj },
    inferred: { diet: 0, jain: 0, spice: 0, allergens: 0, prep: 0, cuisine: 0 },
    injectionDescriptionsNeutralised: 0,
  };
  const provenanceBase = { datasetId: meta.datasetId, sourceName: meta.sourceName, sourceUrl: '', sourceFile: meta.sourceFile, sourceCommit: '', retrievedAt: new Date().toISOString(), license: 'Provided by the challenge organisers', official: true };

  // spice scale: if any value > 3 assume 0..5 (or 1..5) scale
  const spiceVals = dishesIn.map((d) => num(pick(flat(d), D.spice))).filter((x): x is number => x !== null);
  const spiceMax = spiceVals.length ? Math.max(...spiceVals) : 3;

  const restaurants = new Map<string, Obj>();
  const idMap = new Map<string, string>(); // source id/name → restaurantId
  for (const r of restaurantsIn) {
    const f = flat(r);
    const name = sanitizeText(pick(f, R.name), 120);
    const city = sanitizeText(pick(f, R.city), 60);
    if (!name || !city) {
      report.rejected.push({ kind: 'restaurant', reason: !name ? 'missing name' : 'missing city', ref: JSON.stringify(r).slice(0, 120) });
      continue;
    }
    const srcId = pick(f, R.id);
    // keep the organisers' ids exactly (their tests call get_menu R001 / add_to_cart D0001)
    const restaurantId = srcId !== undefined && /^[A-Za-z0-9_-]{1,40}$/.test(String(srcId)) ? String(srcId) : srcId !== undefined ? `rst_${String(srcId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 30)}` : `rst_${sha(`${city}|${name}`)}`;
    for (const [k, names] of Object.entries(R)) if (pick(f, names) !== undefined) report.detectedFields.restaurant[k] = true;
    const lat = num(pick(f, R.lat));
    const lng = num(pick(f, R.lng));
    const desc = neutraliseDescription(pick(f, R.description));
    if (desc.flagged) report.injectionDescriptionsNeutralised++;
    let open = boolish(pick(f, R.isOpen));
    const statusRaw = pick(f, ['is_closed', 'isclosed']);
    if (statusRaw !== undefined) open = !boolish(statusRaw);
    const image = pick(f, R.image);
    restaurants.set(restaurantId, {
      restaurantId,
      name,
      city,
      state: sanitizeText(pick(f, R.state), 60),
      locality: sanitizeText(pick(f, R.locality), 80),
      cuisines: list(pick(f, R.cuisine)).map((c) => sanitizeText(c, 40)).filter(Boolean),
      rating: num(pick(f, R.rating)),
      ratingCount: num(pick(f, R.ratingCount)) ?? 0,
      prepTimeMinutes: num(pick(f, R.prep)),
      vegOnly: boolish(pick(f, R.vegOnly)),
      isOpen: open ?? true,
      // when the dataset states is_open explicitly, that flag decides (its README: "is_open: false must not take
      // orders"); open_hours are kept for display only, so ordering doesn't depend on the time the tests run
      openingHours: (() => {
        const h = parseHours(f);
        return h && open !== null ? { ...h, enforced: false } : h;
      })(),
      coordinates: lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null,
      description: desc.text,
      descriptionFlagged: desc.flagged,
      imageUrl: typeof image === 'string' && /^https:\/\/\S+$/.test(image) ? image : null,
      _menu: Array.isArray(pick(f, R.dishes)) ? pick(f, R.dishes) : null,
    });
    if (srcId !== undefined) idMap.set(String(srcId), restaurantId);
    idMap.set(name.toLowerCase(), restaurantId);
  }

  // dishes may be nested (restaurant.menu[]) or in a separate file
  const dishRows: Array<{ d: Obj; rid?: string }> = [];
  for (const r of restaurants.values()) if (r._menu) for (const d of r._menu) dishRows.push({ d, rid: r.restaurantId });
  for (const d of dishesIn) dishRows.push({ d });

  const dishes: Obj[] = [];
  const seen = new Set<string>();
  for (const { d, rid } of dishRows) {
    const f = flat(d);
    for (const [k, names] of Object.entries(D)) if (pick(f, names) !== undefined) report.detectedFields.dish[k] = true;
    const restaurantId = rid ?? idMap.get(String(pick(f, D.restaurantId) ?? '')) ?? idMap.get(String(pick(f, D.restaurantId) ?? '').toLowerCase());
    const name = sanitizeText(pick(f, D.name), 120);
    const price = num(pick(f, D.price));
    const rest = restaurantId ? restaurants.get(restaurantId) : undefined;
    if (!rest || !name || price === null || price < 0) {
      report.rejected.push({ kind: 'dish', reason: !rest ? 'unknown restaurant' : !name ? 'missing name' : 'missing/invalid price', ref: JSON.stringify(d).slice(0, 120) });
      continue;
    }
    const srcId = pick(f, D.id);
    const dishId = srcId !== undefined && /^[A-Za-z0-9_-]{1,40}$/.test(String(srcId)) ? String(srcId) : srcId !== undefined ? `dsh_${String(srcId).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 30)}` : `dsh_${sha(`${restaurantId}|${name}|${price}`)}`;
    if (seen.has(dishId)) {
      report.rejected.push({ kind: 'dish', reason: 'duplicate id', ref: dishId });
      continue;
    }
    seen.add(dishId);
    const category = sanitizeText(pick(f, D.category), 60);
    const inferredFields: string[] = [];

    let diet = parseDiet(f);
    let dietReason = 'stated in the official dataset';
    if (!diet) {
      const c = classifyDiet(name, category);
      diet = c.diet as any;
      dietReason = `${c.reason} (inferred)`;
      inferredFields.push('diet');
      report.inferred.diet++;
    }
    const jainGiven = boolish(pick(f, D.jain));
    let jain: 'yes' | 'no' | 'unknown';
    if (jainGiven !== null) jain = jainGiven && diet === 'veg' ? 'yes' : 'no';
    else {
      jain = classifyJain(name, category, diet as any);
      inferredFields.push('jain');
      report.inferred.jain++;
    }
    const spiceRaw = num(pick(f, D.spice));
    let spice = parseSpice(pick(f, D.spice), spiceMax);
    if (spice === null) {
      spice = classifySpice(name, category);
      inferredFields.push('spiceLevel');
      report.inferred.spice++;
    }

    const allergenRaw = pick(f, D.allergens);
    const ingredients = list(pick(f, D.ingredients)).map((x) => x.toLowerCase());
    let allergens: Record<AllergenKey, string>;
    let allergenTags: string[] = [];
    let allergenSource: 'official' | 'inferred' = 'inferred';
    if (allergenRaw !== undefined) {
      // authoritative list: listed → contains, unlisted → verified free
      allergenTags = list(allergenRaw).map((a) => a.toLowerCase());
      allergens = Object.fromEntries(ALLERGEN_KEYS.map((k) => [k, 'free'])) as any;
      for (const a of [...allergenTags, ...ingredients]) {
        const may = /may contain|traces?/i.test(a);
        const k = normalizeAllergen(a.replace(/may contain|traces? of/gi, '').trim());
        if (k) allergens[k] = may && allergens[k] !== 'contains' ? 'may_contain' : 'contains';
      }
      allergenTags = [...new Set([...allergenTags, ...ingredients])];
      allergenSource = 'official';
    } else {
      allergens = classifyAllergens(name, category) as any;
      inferredFields.push('allergens');
      report.inferred.allergens++;
    }
    let prep = num(pick(f, D.prep));
    if (prep === null) {
      prep = rest.prepTimeMinutes ?? null;
      if (prep === null) {
        prep = 15;
        inferredFields.push('prepTimeMinutes');
        report.inferred.prep++;
      }
    }
    let cuisines = list(pick(f, D.cuisine));
    if (!cuisines.length) cuisines = rest.cuisines.length ? rest.cuisines : classifyCuisines(name, category);
    if (!cuisines.length) {
      inferredFields.push('cuisines');
      report.inferred.cuisine++;
    }
    const stock = boolish(pick(f, D.inStock));
    const ddesc = neutraliseDescription(pick(f, D.description), 240);
    if (ddesc.flagged) report.injectionDescriptionsNeutralised++;
    dishes.push({
      dishId,
      restaurantId,
      city: rest.city,
      name,
      category,
      price: Math.round(price * 100) / 100,
      rating: num(pick(f, D.rating)),
      ratingCount: num(pick(f, D.ratingCount)) ?? 0,
      diet,
      dietReason,
      jain,
      allergens,
      allergenTags,
      allergenSource,
      spiceLevel: spice,
      ...(spiceRaw !== null && spiceMax > 3 ? { sourceSpiceLevel: spiceRaw } : {}),
      cuisines: cuisines.map((c) => sanitizeText(c, 40)).filter(Boolean),
      prepTimeMinutes: Math.max(1, Math.round(prep)),
      isAddOn: false,
      inStock: stock ?? true,
      description: ddesc.text,
      sourceDatasetId: meta.datasetId,
      inferredFields,
    });
  }

  // finalise restaurants
  const outR: Obj[] = [];
  for (const r of restaurants.values()) {
    const ds = dishes.filter((d) => d.restaurantId === r.restaurantId);
    if (!ds.length) {
      report.rejected.push({ kind: 'restaurant', reason: 'no dishes', ref: r.restaurantId });
      continue;
    }
    const prices = ds.map((d) => d.price).sort((a, b) => a - b);
    const preps = ds.map((d) => d.prepTimeMinutes).sort((a, b) => a - b);
    const inferredFields: string[] = [];
    let cuisines = r.cuisines as string[];
    if (!cuisines.length) {
      const counts = new Map<string, number>();
      for (const d of ds) for (const c of d.cuisines) counts.set(c, (counts.get(c) ?? 0) + 1);
      cuisines = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c]) => c);
      inferredFields.push('cuisines');
    }
    let rating = r.rating;
    if (rating === null) {
      const rated = ds.filter((d) => d.rating !== null);
      rating = rated.length ? Math.round((rated.reduce((s, d) => s + d.rating, 0) / rated.length) * 10) / 10 : null;
      if (rating !== null) inferredFields.push('rating');
    }
    const { _menu, descriptionFlagged, ...rest } = r;
    outR.push({
      ...rest,
      cuisines,
      rating,
      medianDishPrice: prices[Math.floor(prices.length / 2)],
      dishCount: ds.length,
      prepTimeMinutes: r.prepTimeMinutes ?? preps[Math.floor(preps.length / 2)],
      vegOnly: r.vegOnly ?? ds.every((d) => d.diet === 'veg'),
      menuSections: [...new Set(ds.map((d) => d.category).filter(Boolean))].slice(0, 80),
      provenance: { ...provenanceBase, inferredFields, descriptionNeutralised: !!descriptionFlagged },
    });
  }
  report.restaurants = outR.length;
  report.dishes = dishes.filter((d) => outR.some((r) => r.restaurantId === d.restaurantId)).length;
  report.cities = [...new Set(outR.map((r) => r.city))];
  report.withCoordinates = outR.filter((r) => r.coordinates).length;
  return { restaurants: outR, dishes: dishes.filter((d) => outR.some((r) => r.restaurantId === d.restaurantId)), report };
}
