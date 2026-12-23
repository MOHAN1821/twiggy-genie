/**
 * In-memory catalogue cache (per city). The catalogue changes rarely (imports, admin stock/open toggles), but search
 * ran a heavy aggregation on every request — 8–10 s against a slow / free-tier Atlas link. Each city's dishes and
 * restaurants are now read once (projected fields only) and kept for CACHE_TTL_MS; admin changes and the store
 * seed invalidate it immediately.
 *
 * Queries are the SAME MongoDB filter objects as before (including dishSafetyMongoFilter), evaluated by a small
 * matcher that supports exactly the operators those filters use. Unknown operators throw, so a future filter can't be
 * silently ignored.
 */
import { Dish } from '../models/Dish.js';
import { Restaurant } from '../models/Restaurant.js';

import { env } from '../config/env.js';

// tests edit the database directly, so they read fresh data (same matcher, no stale cache) unless a test opts in
let ttlOverride: number | null = null;
export const __setCatalogTtlForTests = (ms: number | null) => (ttlOverride = ms);
const ttl = () => ttlOverride ?? (env.NODE_ENV === 'test' ? 0 : 10 * 60 * 1000);
export const DISH_PROJECTION =
  'dishId restaurantId cityKey name nameKey category price rating ratingCount diet dietReason jain spiceLevel cuisines prepTimeMinutes inStock isAddOn allergens allergenSource allergenTags itemId unit description';

type Doc = Record<string, any>;
const dishCache = new Map<string, { at: number; p: Promise<Doc[]> }>();
const restCache = new Map<string, { at: number; p: Promise<Doc[]> }>();

export function invalidateCatalogData() {
  dishCache.clear();
  restCache.clear();
  cityKeysCache = null;
}

const refreshing = new Set<string>();
function cached(map: Map<string, { at: number; p: Promise<Doc[]> }>, key: string, load: () => Promise<Doc[]>) {
  const hit = map.get(key);
  if (hit && Date.now() - hit.at < ttl()) return hit.p;
  if (hit && ttl() > 0) {
    // expired: serve the current copy now and refresh in the background (stale-while-revalidate)
    const rk = `${map === dishCache ? 'd' : 'r'}:${key}`;
    if (!refreshing.has(rk)) {
      refreshing.add(rk);
      load()
        .then((rows) => map.set(key, { at: Date.now(), p: Promise.resolve(rows) }))
        .catch(() => {})
        .finally(() => refreshing.delete(rk));
    }
    return hit.p;
  }
  const p = load().catch((e) => {
    map.delete(key);
    throw e;
  });
  map.set(key, { at: Date.now(), p });
  return p;
}

let cityKeysCache: { at: number; p: Promise<string[]> } | null = null;
const allCityKeys = () => {
  if (!cityKeysCache || Date.now() - cityKeysCache.at > Math.max(ttl(), 1)) cityKeysCache = { at: Date.now(), p: Restaurant.distinct('cityKey').exec() as Promise<string[]> }; // .exec(): a real Promise (a Query can only run once)
  return cityKeysCache.p;
};
/** Every dish of every city (from the in-memory catalogue) — for vocabulary / cuisine lists. */
export async function allDishes(): Promise<Doc[]> {
  return (await Promise.all((await allCityKeys()).map(cityDishes))).flat();
}

/** Load every city's catalogue into memory (called in the background at server start). */
export async function warmCatalog(): Promise<{ cities: number; dishes: number; ms: number }> {
  const t0 = Date.now();
  const keys = await allCityKeys();
  const lists = await Promise.all(keys.map((k) => Promise.all([cityDishes(k), cityRestaurants(k)])));
  return { cities: keys.length, dishes: lists.reduce((n, [d]) => n + d.length, 0), ms: Date.now() - t0 };
}

export function cityDishes(cityKey: string): Promise<Doc[]> {
  return cached(dishCache, cityKey, async () =>
    (await Dish.find({ cityKey }).select(DISH_PROJECTION).lean()).map((d: any) => ({ ...d, description: typeof d.description === 'string' ? d.description.slice(0, 300) : d.description })),
  );
}
export function cityRestaurants(cityKey: string): Promise<Doc[]> {
  return cached(restCache, cityKey, async () => (await Restaurant.find({ cityKey }).lean()) as Doc[]);
}

/** Dishes for a query whose cityKey is a string or { $in: [...] }. */
export async function dishesForQuery(q: Doc): Promise<Doc[]> {
  const keys: string[] = typeof q.cityKey === 'string' ? [q.cityKey] : Array.isArray(q.cityKey?.$in) ? q.cityKey.$in : [];
  if (!keys.length) throw new Error('catalogCache: query needs a cityKey');
  const lists = await Promise.all(keys.map(cityDishes));
  return lists.flat().filter((d) => matches(d, q));
}
export async function restaurantsForCities(cityKeys: string[]): Promise<Doc[]> {
  return (await Promise.all([...new Set(cityKeys)].map(cityRestaurants))).flat();
}

// ---------------------------------------------------------------------------
// Minimal MongoDB filter matcher (the operators our catalogue filters use).
// ---------------------------------------------------------------------------
const get = (doc: Doc, path: string) => path.split('.').reduce<any>((v, k) => (v == null ? undefined : v[k]), doc);

function cmpValue(v: any, cond: any): boolean {
  if (cond instanceof RegExp) return typeof v === 'string' ? cond.test(v) : Array.isArray(v) && v.some((x) => typeof x === 'string' && cond.test(x));
  if (cond === null || typeof cond !== 'object' || Array.isArray(cond)) {
    // equality; arrays match when any element equals (MongoDB semantics)
    if (Array.isArray(v) && !Array.isArray(cond)) return v.some((x) => x === cond);
    return v === cond || (cond === null && v === undefined);
  }
  for (const [op, arg] of Object.entries(cond)) {
    switch (op) {
      case '$eq':
        if (!cmpValue(v, arg)) return false;
        break;
      case '$ne':
        if (cmpValue(v, arg)) return false;
        break;
      case '$in':
        if (!(arg as any[]).some((a) => cmpValue(v, a))) return false;
        break;
      case '$nin':
        if ((arg as any[]).some((a) => cmpValue(v, a))) return false;
        break;
      case '$lte':
        if (!(typeof v === 'number' && v <= (arg as number))) return false;
        break;
      case '$lt':
        if (!(typeof v === 'number' && v < (arg as number))) return false;
        break;
      case '$gte':
        if (!(typeof v === 'number' && v >= (arg as number))) return false;
        break;
      case '$gt':
        if (!(typeof v === 'number' && v > (arg as number))) return false;
        break;
      case '$exists':
        if ((v !== undefined) !== Boolean(arg)) return false;
        break;
      case '$regex': {
        const re = arg instanceof RegExp ? arg : new RegExp(String(arg), String((cond as any).$options ?? ''));
        if (!cmpValue(v, re)) return false;
        break;
      }
      case '$options':
        break;
      case '$not':
        if (cmpValue(v, arg)) return false;
        break;
      default:
        throw new Error(`catalogCache: unsupported operator ${op}`);
    }
  }
  return true;
}

export function matches(doc: Doc, q: Doc): boolean {
  for (const [k, cond] of Object.entries(q)) {
    if (k === '$or') {
      if (!(cond as Doc[]).some((sub) => matches(doc, sub))) return false;
    } else if (k === '$and') {
      if (!(cond as Doc[]).every((sub) => matches(doc, sub))) return false;
    } else if (k === '$nor') {
      if ((cond as Doc[]).some((sub) => matches(doc, sub))) return false;
    } else if (k.startsWith('$')) {
      throw new Error(`catalogCache: unsupported operator ${k}`);
    } else if (!cmpValue(get(doc, k), cond)) return false;
  }
  return true;
}
