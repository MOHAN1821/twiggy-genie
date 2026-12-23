import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import { Restaurant } from '../models/Restaurant.js';
import { Dish } from '../models/Dish.js';
import { User } from '../models/User.js';
import { cityKey, matchServedCity } from '../domain/city.js';
import { KNOWN_LOCALITIES, SUPPORTED_CITIES, SUPPORTED_CITY_KEYS, SUPPORTED_CITY_NAMES, isSupportedCityKey, requireSupportedCity, supportedCity, supportedCityForPlace, supportedCityList } from '../domain/supportedCities.js';
import { distanceKm, etaMinutes, registerCityCentres } from '../domain/eta.js';
import { dishSafetyMongoFilter, evaluateDishSafety, splitAllergens, type SafetyResult } from '../domain/guardrails.js';
import { ALLERGEN_KEYS } from '../domain/classify.js';
import { geocode, nearestServedCities, routeMinutes } from '../domain/geo.js';
import { AppError, Errors } from '../utils/errors.js';
import { escapeRegex } from '../utils/ids.js';
import { isOpenNow } from '../domain/hours.js';
import { neutraliseDescription } from '../domain/untrusted.js';
import { STORE_CITY_KEY, STORE_ID, STORE_NOTICE, ensureStoreCatalog } from './storeCatalog.js';
import { allDishes, dishesForQuery, invalidateCatalogData, matches, restaurantsForCities } from './catalogCache.js';

// ---------------------------------------------------------------------------
// Users & location
// ---------------------------------------------------------------------------
export type LeanUser = {
  _id: any;
  isEvalUser?: boolean;
  email: string;
  name?: string;
  diet: string;
  allergens: string[];
  defaultBudget: number;
  city?: string;
  addresses?: Array<{ _id?: any; label?: string; type?: string; house?: string; building?: string; street?: string; landmark?: string; line1?: string; locality?: string; city: string; state?: string; pincode?: string; lat?: number; lng?: number; isDefault?: boolean }>;
};

/**
 * Per-request user cache (AsyncLocalStorage): a Genie turn calls several tools that each need the profile;
 * inside turnScope() the user is read from the database once per turn instead of once per tool call.
 */
const userScope = new AsyncLocalStorage<Map<string, Promise<LeanUser>>>();
export const turnScope = <T>(fn: () => Promise<T>) => userScope.run(new Map(), fn);
/** After the user record changed inside a turn (e.g. delivery address switched), later tool calls must re-read it. */
export const forgetTurnUser = (userId: string) => userScope.getStore()?.delete(String(userId));

export async function loadUser(userId: string): Promise<LeanUser> {
  const cache = userScope.getStore();
  const key = String(userId);
  if (cache?.has(key)) return cache.get(key)!;
  const p = (async () => {
    const u = await User.findById(userId).lean();
    if (!u) throw Errors.unauthorized('User not found');
    return u as unknown as LeanUser;
  })();
  if (cache) {
    cache.set(key, p);
    p.catch(() => cache.delete(key));
  }
  return p;
}

/** The ACTIVE delivery address: the one the user selected, else their default, else the first. */
export function defaultAddress(user: LeanUser) {
  const list = user.addresses ?? [];
  const active = (user as any).activeAddressId ? list.find((a: any) => String(a._id) === String((user as any).activeAddressId)) : null;
  return active ?? list.find((a) => a.isDefault) ?? list[0] ?? null;
}

export interface CustomerLocation {
  city: string;
  cityKey: string;
  locality: string | null;
  lat: number | null;
  lng: number | null;
}

/** Resolve the city for an operation: explicit request > profile city > default address. Never substituted. */
/** Where the user's food is delivered: selected address city, else profile city. '' if unknown. */
export function deliveryCity(user: LeanUser): string {
  // Same priority as resolveLocation: the profile city is kept in sync with the selected address.
  return user.city || defaultAddress(user)?.city || '';
}

/** A restaurant is orderable for the user only when it is in the user's delivery city (spelling-tolerant). */
export function deliverabilityProblem(user: LeanUser, restaurant: { name: string; city: string; cityKey: string }): string | null {
  if (restaurant.cityKey === STORE_CITY_KEY) return null; // Twiggy Mart serves every city
  const city = deliveryCity(user);
  if (!city) return null; // no address yet → CITY_REQUIRED is raised elsewhere where needed
  if (matchServedCity(city, [{ cityKey: restaurant.cityKey }])) return null;
  return `${restaurant.name} is in ${restaurant.city}, but your delivery address is in ${city}. Change your delivery address to order from here.`;
}

export function resolveLocation(user: LeanUser, cityOverride?: string | null): CustomerLocation {
  const addr = defaultAddress(user);
  // Explicit request city > saved profile city > default address city. Never substituted.
  const override = cityOverride && cityOverride.trim() && cityKey(cityOverride) !== cityKey('All India') ? cityOverride.trim() : '';
  const raw = override || user.city || addr?.city || '';
  if (!raw) throw new AppError('CITY_REQUIRED', `No city specified. Choose one of ${supportedCityList()} or set your delivery address.`, 400, { supportedCities: SUPPORTED_CITY_NAMES });
  // only the six supported cities — anything else is refused, never swapped for another city
  const city = requireSupportedCity(raw).city;
  const sameAsAddress = addr && cityKey(addr.city) === cityKey(city);
  return {
    city,
    cityKey: cityKey(city),
    locality: sameAsAddress ? addr!.locality || null : null,
    lat: sameAsAddress && typeof addr!.lat === 'number' ? addr!.lat : null,
    lng: sameAsAddress && typeof addr!.lng === 'number' ? addr!.lng : null,
  };
}

// ---------------------------------------------------------------------------
// Cities & cuisines (derived from the imported data, cached)
// ---------------------------------------------------------------------------
let cityCache: { at: number; data: Array<{ city: string; cityKey: string; state: string; restaurants: number }> } | null = null;
let cuisineCache: { at: number; data: string[] } | null = null;
const TTL = 5 * 60 * 1000;

export function invalidateCatalogCache() {
  cityCache = null;
  cuisineCache = null;
  invalidateCatalogData();
}

export async function listCities() {
  if (cityCache && Date.now() - cityCache.at < TTL) return cityCache.data;
  const rows = await Restaurant.aggregate([
    { $match: { cityKey: { $in: [...SUPPORTED_CITY_KEYS] }, restaurantId: { $not: /^demo_/ } } }, // imported data outside the six cities is never served
    { $group: { _id: '$cityKey', city: { $first: '$city' }, state: { $first: '$state' }, restaurants: { $sum: 1 }, lat: { $avg: '$coordinates.lat' }, lng: { $avg: '$coordinates.lng' } } },
    { $sort: { city: 1 } },
  ]);
  const data = rows.map((r) => ({ city: r.city, cityKey: r._id, state: r.state, restaurants: r.restaurants }));
  // data-driven city centres (centroid of restaurants that have real coordinates)
  registerCityCentres(rows.filter((r) => typeof r.lat === 'number' && typeof r.lng === 'number').map((r) => [r._id, { lat: r.lat, lng: r.lng }]));
  cityCache = { at: Date.now(), data };
  return data;
}

/**
 * A place named in a request → the supported city it belongs to: the city itself ("vizag"), a locality from our
 * restaurant data or the known-locality list ("Gachibowli" → Hyderabad, "Gajuwaka" → Visakhapatnam), else the geocoder
 * (by name, then by coordinates). null = outside the six cities (or unknown) — the caller asks; nothing is guessed.
 */
/** A locality we know (known-locality list or our restaurant data) → its supported city; no network. */
export async function localityCity(place: string): Promise<{ city: string; name: string } | null> {
  const k = cityKey(place);
  if (!k) return null;
  for (const c of SUPPORTED_CITIES) {
    const l = (KNOWN_LOCALITIES[c.cityKey] ?? []).find((x) => cityKey(x) === k);
    if (l) return { city: c.city, name: l };
  }
  const hit = (await restaurantsForCities([...SUPPORTED_CITY_KEYS])).find((r: any) => r.locality && cityKey(r.locality) === k);
  const city = hit ? supportedCity(hit.city)?.city : null;
  return hit && city ? { city, name: hit.locality } : null;
}

export async function resolveSupportedPlace(place: string): Promise<{ city: string; locality: string | null } | null> {
  const direct = supportedCity(place);
  if (direct) return { city: direct.city, locality: null };
  const k = cityKey(place);
  if (!k) return null;
  for (const c of SUPPORTED_CITIES) if ((KNOWN_LOCALITIES[c.cityKey] ?? []).some((l) => cityKey(l) === k)) return { city: c.city, locality: place };
  const rows = await restaurantsForCities([...SUPPORTED_CITY_KEYS]);
  const hit = rows.find((r: any) => r.locality && cityKey(r.locality) === k);
  if (hit) return { city: supportedCity(hit.city)?.city ?? hit.city, locality: hit.locality };
  const g = await geocode(`${place}, India`).catch(() => null);
  const sc = g ? supportedCityForPlace(g) : null;
  return sc ? { city: sc.city, locality: place } : null;
}

/** The six supported cities with the number of imported partner restaurants in each (0 = no menu data yet). */
export async function supportedCitiesWithCounts() {
  const withData = await listCities();
  return SUPPORTED_CITIES.map((c) => ({ city: c.city, cityKey: c.cityKey, state: c.state, pinHint: c.pinHint, pinPattern: c.pinPattern.source, restaurants: withData.find((d) => d.cityKey === c.cityKey)?.restaurants ?? 0 }));
}

/** Restaurants outside the six supported cities are never served (Twiggy Mart is everywhere we serve). */
export const servedRestaurant = <T extends { cityKey?: string | null }>(r: T | null | undefined): r is T => !!r && (r.cityKey === STORE_CITY_KEY || isSupportedCityKey(r.cityKey));

export async function listCuisines(): Promise<string[]> {
  if (cuisineCache && Date.now() - cuisineCache.at < TTL) return cuisineCache.data;
  // from the in-memory catalogue; store categories never leak into restaurant cuisine matching
  const data = [...new Set((await allDishes()).filter((d) => d.restaurantId !== STORE_ID && !String(d.restaurantId).startsWith('demo_')).flatMap((d) => (d.cuisines ?? []) as string[]))].filter(Boolean).sort();
  cuisineCache = { at: Date.now(), data };
  return data;
}

/** Map free text like "chinese", "pizza", "south indian", "dessert" onto the dataset's cuisine names. */
export async function resolveCuisines(input?: string | null): Promise<string[]> {
  if (!input) return [];
  const q = input.toLowerCase().trim().replace(/s$/, '');
  if (!q) return [];
  const all = await listCuisines();
  const exact = all.filter((c) => c.toLowerCase() === input.toLowerCase().trim());
  if (exact.length) return exact;
  return all.filter((c) => {
    const lc = c.toLowerCase();
    if (lc.includes(q)) return true;
    return lc.split(/\s*(?:&|and|,)\s*|\s+/).some((part) => part && (part.replace(/s$/, '') === q || q.split(' ').every((w) => lc.includes(w))));
  });
}

// ---------------------------------------------------------------------------
// Shapes returned to API/MCP/agent
// ---------------------------------------------------------------------------
export function summarizeSafety(s: SafetyResult) {
  return { verdict: s.verdict, reasons: s.reasons, unverifiedAllergens: s.unverifiedAllergens };
}

export function dishView(d: any, safety: SafetyResult, eta?: number) {
  d = { ...d, name: String(d.name ?? '').replace(/_x000D_/gi, ' ').replace(/\s+/g, ' ').trim() }; // spreadsheet line-break codes in the source data
  const known: string[] = [];
  for (const k of ALLERGEN_KEYS) {
    const st = d.allergens?.[k];
    if (st === 'contains') known.push(k);
    else if (st === 'may_contain') known.push(`${k} (may contain)`);
  }
  return {
    dishId: d.dishId as string,
    restaurantId: d.restaurantId as string,
    name: d.name as string,
    category: d.category as string,
    price: d.price as number,
    rating: (d.rating ?? null) as number | null,
    ratingCount: (d.ratingCount ?? 0) as number,
    diet: d.diet as string,
    jain: d.jain as string,
    spiceLevel: d.spiceLevel as number,
    /** the dataset's own spice_level (official data: 0–5), when it uses a wider scale than Twiggy's 0–3 */
    ...(d.sourceSpiceLevel !== undefined && d.sourceSpiceLevel !== null ? { spice_level: d.sourceSpiceLevel as number } : {}),
    cuisines: (d.cuisines ?? []) as string[],
    prepTimeMinutes: d.prepTimeMinutes as number,
    etaMinutes: eta ?? null,
    inStock: d.inStock !== false,
    allergenDeclarations: known,
    /** allergens the data positively marks as absent (anything not listed here or above is unknown) */
    allergenFree: ALLERGEN_KEYS.filter((k) => d.allergens?.[k] === 'free') as string[],
    allergenSource: (d.allergenSource ?? 'inferred') as string,
    imageUrl: (d.imageUrl ?? null) as string | null,
    description: neutraliseDescription(d.description, 240).text,
    safety: summarizeSafety(safety),
    /** Twiggy Mart items: catalogue id and pack size */
    itemId: (d.itemId ?? null) as string | null,
    unit: (d.unit ?? null) as string | null,
    source: (d.restaurantId === STORE_ID ? 'twiggy_mart' : 'restaurant') as 'twiggy_mart' | 'restaurant',
  };
}
export type DishView = ReturnType<typeof dishView>;

export function restaurantView(r: any, loc: CustomerLocation | null) {
  const dist = distanceKm(r, loc);
  return {
    restaurantId: r.restaurantId as string,
    name: r.name as string,
    city: r.city as string,
    locality: r.locality as string,
    cuisines: (r.cuisines ?? []) as string[],
    rating: (r.rating ?? null) as number | null,
    ratingCount: (r.ratingCount ?? 0) as number,
    isOpen: isOpenNow(r),
    openingHours: (r.openingHours ?? null) as { open: string; close: string } | null,
    // untrusted third-party text; instruction-like descriptions are withheld (see domain/untrusted.ts)
    description: neutraliseDescription(r.description, 400).text,
    vegOnly: !!r.vegOnly,
    medianDishPrice: (r.medianDishPrice ?? null) as number | null,
    dishCount: (r.dishCount ?? 0) as number,
    prepTimeMinutes: r.prepTimeMinutes as number,
    distanceKm: Math.round(dist.km * 10) / 10,
    distanceMethod: dist.method,
    etaMinutes: etaMinutes(r.prepTimeMinutes ?? 15, dist.km),
    imageUrl: (r.imageUrl ?? null) as string | null,
    kind: (r.isStore ? 'store' : 'restaurant') as 'store' | 'restaurant',
    storeNotice: r.isStore ? STORE_NOTICE : null,
    source: r.provenance ? { name: r.provenance.sourceName, url: r.provenance.sourceUrl, official: !!r.provenance.official } : null,
  };
}
export type RestaurantView = ReturnType<typeof restaurantView>;

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------
export const SearchFiltersSchema = z.object({
  query: z.string().max(120).optional().describe('Free-text dish/restaurant keywords, e.g. "paneer biryani"'),
  city: z.string().max(60).optional().describe('City to search. Defaults to the user profile city/default address.'),
  cuisine: z.string().max(60).optional().describe('Cuisine/food style, e.g. "Chinese", "South Indian", "Desserts"'),
  dietFilter: z.enum(['veg', 'egg', 'nonveg']).optional().describe('Restrict dishes to this diet class (can only narrow the user profile, never widen it)'),
  jainOnly: z.boolean().optional().describe('Only verified Jain-friendly dishes'),
  minPrice: z.number().min(0).optional(),
  maxPrice: z.number().min(0).optional().describe('Maximum price of a single dish (INR)'),
  minRating: z.number().min(0).max(5).optional(),
  minSpice: z.number().int().min(0).max(3).optional().describe('0 = not spicy … 3 = very spicy'),
  maxSpice: z.number().int().min(0).max(3).optional(),
  excludeAllergens: z.array(z.string().max(40)).max(12).optional().describe('Extra allergens to exclude in addition to the profile'),
  maxEtaMinutes: z.number().int().min(5).max(240).optional().describe('Maximum delivery time (prep + travel)'),
  excludeRestaurantIds: z.array(z.string()).max(50).optional(),
  restaurantIds: z.array(z.string()).max(10).optional().describe('Only these restaurants (e.g. the one the user named)'),
  sortBy: z.enum(['relevance', 'distance', 'rating', 'eta']).optional().describe('Sort restaurants (default relevance). distance uses the estimated distance.'),
  includeNearby: z.boolean().optional().describe('When the city has no restaurants, suggest the nearest served cities (default true)'),
  includeClosed: z.boolean().optional(),
  limit: z.number().int().min(1).max(60).optional(),
  offset: z.number().int().min(0).max(2000).optional(),
});
export type SearchFilters = z.infer<typeof SearchFiltersSchema>;

function tokens(q?: string): string[] {
  if (!q) return [];
  const STOP = new Set(['the', 'and', 'with', 'for', 'some', 'any', 'food', 'dish', 'dishes', 'order', 'something', 'from', 'a', 'an', 'of', 'in', 'me']);
  // singular stem ("pizzas" → "pizza", "mangoes" → "mango"); wordRe() matches the plural forms again
  const stem = (t: string) => (t.length > 4 && t.endsWith('oes') ? t.slice(0, -2) : t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t);
  return [...new Set(q.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((t) => t.length >= 2 && !STOP.has(t)).map(stem))].slice(0, 6);
}

/** Whole-word, plural-tolerant pattern: "butter" matches "Butter Naan" but not "Butterscotch". */
const wordRe = (t: string) => `\\b${escapeRegex(t)}(?:s|es)?\\b`;

function tokenScore(d: any, toks: string[]): number {
  if (!toks.length) return 0;
  const hay = `${d.nameKey ?? d.name?.toLowerCase()} ${String(d.category ?? '').toLowerCase()}`;
  return toks.reduce((s, t) => s + (new RegExp(wordRe(t)).test(hay) ? (hay.startsWith(t) ? 1.2 : 1) : 0), 0);
}

function partialScore(d: any, toks: string[]): number {
  const hay = `${d.nameKey ?? d.name?.toLowerCase()} ${String(d.category ?? '').toLowerCase()}`;
  return toks.reduce((s, t) => s + (new RegExp(`\\b${escapeRegex(t)}`).test(hay) ? 0.8 : 0), 0);
}

/** Dish fields used by search scoring, safety checks and dishView (projection for aggregations). */
const DISH_FIELDS = Object.fromEntries(
  ['dishId', 'restaurantId', 'cityKey', 'name', 'nameKey', 'category', 'price', 'rating', 'ratingCount', 'diet', 'dietReason', 'jain', 'spiceLevel', 'cuisines', 'prepTimeMinutes', 'inStock', 'isAddOn', 'allergens', 'allergenSource', 'allergenTags', 'itemId', 'unit'].map((k) => [k, `$${k}`]),
);
(DISH_FIELDS as any).description = { $substrCP: [{ $ifNull: ['$description', ''] }, 0, 300] };

/** Twiggy Mart (own catalogue) is never offered to evaluation users, so it cannot affect eval results. */
const storeAllowed = (user: LeanUser) => !user.isEvalUser;

function effectiveProfile(user: LeanUser, extraAllergens?: string[]) {
  return { diet: user.diet, allergens: [...(user.allergens ?? []), ...(extraAllergens ?? [])] };
}

export async function searchRestaurants(user: LeanUser, filters: SearchFilters) {
  const mark: Array<[string, number]> = [];
  let tm = Date.now();
  const lap = (name: string) => {
    const n = Date.now();
    mark.push([name, n - tm]);
    tm = n;
  };
  await ensureStoreCatalog();
  lap('store');
  let loc = resolveLocation(user, filters.city);
  const cities = await listCities();
  lap('cities');
  const known = matchServedCity(loc.city, cities);
  // Catalogue restaurants only in their own city (never substituted); Twiggy Mart (own catalogue) in every city.
  const near = !known && filters.includeNearby !== false ? (await nearestServedCities(cities, { city: loc.city, lat: loc.lat, lng: loc.lng })).cities : ([] as Array<{ city: string; distanceKm: number }>);
  if (known && loc.cityKey !== known.cityKey) loc = { ...resolveLocation(user, known.city) };
  const deliverable = known ? !deliverabilityProblem(user, { name: '', city: known.city, cityKey: known.cityKey }) : true;
  const profile = effectiveProfile(user, filters.excludeAllergens);
  const q: Record<string, any> = { cityKey: known ? known.cityKey : storeAllowed(user) ? STORE_CITY_KEY : '__none__', inStock: true, isAddOn: false, ...dishSafetyMongoFilter(profile) };
  if (filters.dietFilter) {
    const allowed: string[] = q.diet.$in;
    const want = filters.dietFilter === 'veg' ? ['veg'] : filters.dietFilter === 'egg' ? ['egg'] : ['nonveg'];
    q.diet = { $in: allowed.filter((d) => want.includes(d)) };
  }
  if (filters.jainOnly) q.jain = 'yes';
  if (filters.minPrice !== undefined || filters.maxPrice !== undefined) {
    q.price = {};
    if (filters.minPrice !== undefined) q.price.$gte = filters.minPrice;
    if (filters.maxPrice !== undefined) q.price.$lte = filters.maxPrice;
  }
  if (filters.minSpice !== undefined || filters.maxSpice !== undefined) {
    q.spiceLevel = {};
    if (filters.minSpice !== undefined) q.spiceLevel.$gte = filters.minSpice;
    if (filters.maxSpice !== undefined) q.spiceLevel.$lte = filters.maxSpice;
  }
  let toks = tokens(filters.query);
  let cuisineNames: string[] = [];
  if (filters.cuisine) {
    cuisineNames = await resolveCuisines(filters.cuisine);
    if (cuisineNames.length) q.cuisines = { $in: cuisineNames };
    else toks = [...new Set([...toks, ...tokens(filters.cuisine)])];
  }
  if (toks.length) {
    q.$or = toks.flatMap((t) => [{ nameKey: { $regex: wordRe(t) } }, { category: { $regex: wordRe(t), $options: 'i' } }]);
  }
  // Twiggy Mart joins catalogue-city results when the user searched for something (fruit, cake, milk…);
  // a plain browse lists restaurants only. In a city without catalogue restaurants, Twiggy Mart is all there is.
  if (known && storeAllowed(user) && (toks.length || cuisineNames.length)) q.cityKey = { $in: [known.cityKey, STORE_CITY_KEY] };
  if (filters.excludeRestaurantIds?.length) q.restaurantId = { $nin: filters.excludeRestaurantIds };
  if (filters.restaurantIds?.length) q.restaurantId = { ...(q.restaurantId ?? {}), $in: filters.restaurantIds };

  // Group per restaurant in the database so EVERY matching restaurant is considered (a flat dish
  // query with a cap silently dropped restaurants in large cities). Keep the best 40 dishes each.
  // a plain browse shows ≤5 dishes per restaurant; a query / ETA filter needs a deeper pool to choose from
  const perRestaurant = toks.length || filters.maxEtaMinutes !== undefined || filters.minSpice !== undefined ? 40 : 12;
  // Group per restaurant so EVERY matching restaurant is considered; keep the best N dishes each.
  // Runs on the in-memory city catalogue (catalogCache) with the same filter object as the database query.
  const byRating = (a: any, b: any) => (b.rating ?? -Infinity) - (a.rating ?? -Infinity) || (b.ratingCount ?? 0) - (a.ratingCount ?? 0) || a.price - b.price || String(a.dishId).localeCompare(String(b.dishId));
  const runGroups = async (match: Record<string, any>) => {
    const by = new Map<string, any[]>();
    for (const d of await dishesForQuery(match)) {
      const list = by.get(d.restaurantId);
      if (list) list.push(d);
      else by.set(d.restaurantId, [d]);
    }
    return [...by.entries()].map(([id, ds]) => ({ _id: id, n: ds.length, minPrice: Math.min(...ds.map((d) => d.price)), maxPrice: Math.max(...ds.map((d) => d.price)), dishes: ds.sort(byRating).slice(0, perRestaurant) }));
  };
  // A query that names a restaurant ("Dosa House 41", "order from Chaat Point 23") returns that restaurant with
  // its safe dishes, instead of dishes whose names share a word. Only the name matches — never its description.
  const normName = (x: string) => String(x ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const nq = normName(filters.query ?? '');
  let nameHit: string[] = [];
  if (nq.length >= 3 && nq.split(' ').length >= 2) {
    const cks: string[] = typeof q.cityKey === 'string' ? [q.cityKey] : q.cityKey?.$in ?? [];
    const all = cks.length ? await restaurantsForCities(cks) : [];
    nameHit = all.filter((r: any) => { const n = normName(r.name); return n === nq || (` ${nq} `).includes(` ${n} `) || (` ${n} `).includes(` ${nq} `); }).map((r: any) => r.restaurantId);
  }
  if (nameHit.length) {
    const { $or: _or, ...rest } = q;
    q.restaurantId = { ...(typeof q.restaurantId === 'object' ? q.restaurantId : {}), $in: nameHit };
    delete q.$or;
    Object.assign(q, rest, { restaurantId: q.restaurantId });
    toks = [];
  }
  let groups = await runGroups(q);
  lap('dishes');
  let partial = false;
  if (!groups.length && toks.length) {
    // nothing for whole words ("panee") → partial, case-insensitive word-start match ("paneer", "panipuri")
    partial = true;
    groups = await runGroups({ ...q, $or: toks.flatMap((t) => [{ nameKey: { $regex: `\\b${escapeRegex(t)}` } }, { category: { $regex: `\\b${escapeRegex(t)}`, $options: 'i' } }]) });
  }
  const byRest = new Map<string, any[]>(groups.map((g: any) => [g._id, g.dishes]));
  const groupStats = new Map<string, { n: number; minPrice: number; maxPrice: number }>(groups.map((g: any) => [g._id, { n: g.n, minPrice: g.minPrice, maxPrice: g.maxPrice }]));
  const rq: Record<string, any> = { restaurantId: { $in: [...byRest.keys()] } };
  if (!filters.includeClosed) rq.isOpen = true;
  if (filters.minRating !== undefined) rq.rating = { $gte: filters.minRating };
  const cityKeysQ: string[] = typeof q.cityKey === 'string' ? [q.cityKey] : q.cityKey.$in;
  const rests = (await restaurantsForCities(cityKeysQ)).filter((r) => matches(r, rq) && (filters.includeClosed || isOpenNow(r)));
  lap('restaurants');

  const results: Array<RestaurantView & { matchingDishes: DishView[]; priceMin: number; priceMax: number; score: number; matchCount: number }> = [];
  for (const r of rests) {
    const rv = restaurantView(r, loc);
    const travelKm = rv.distanceKm;
    let candidates = (byRest.get(r.restaurantId) ?? []).map((d) => ({
      d,
      ts: partial ? partialScore(d, toks) : tokenScore(d, toks),
      eta: etaMinutes(d.prepTimeMinutes ?? 15, travelKm),
      safety: evaluateDishSafety(profile, d as any),
    }));
    candidates = candidates.filter((c) => c.safety.verdict !== 'blocked');
    if (filters.maxEtaMinutes !== undefined) candidates = candidates.filter((c) => c.eta <= filters.maxEtaMinutes!);
    if (toks.length) candidates = candidates.filter((c) => c.ts > 0);
    if (!candidates.length) continue;
    candidates.sort((a, b) => b.ts - a.ts || (b.d.rating ?? 0) - (a.d.rating ?? 0) || (b.d.ratingCount ?? 0) - (a.d.ratingCount ?? 0) || a.d.price - b.d.price);
    const best = candidates[0];
    const top = candidates.slice(0, 5);
    const etaForQuery = Math.max(...top.slice(0, 3).map((c) => c.eta));
    const score = best.ts * 2 + (rv.rating ?? 3.8) + Math.log10(1 + candidates.length) * 0.5 - etaForQuery / 30;
    results.push({
      ...rv,
      etaMinutes: Math.min(...top.map((c) => c.eta)),
      matchingDishes: top.map((c) => dishView(c.d, c.safety, c.eta)),
      priceMin: filters.maxEtaMinutes === undefined ? groupStats.get(r.restaurantId)!.minPrice : Math.min(...candidates.map((c) => c.d.price)),
      priceMax: filters.maxEtaMinutes === undefined ? groupStats.get(r.restaurantId)!.maxPrice : Math.max(...candidates.map((c) => c.d.price)),
      score: Math.round(score * 100) / 100,
      matchCount: filters.maxEtaMinutes === undefined && !toks.length ? groupStats.get(r.restaurantId)!.n : candidates.length,
    });
  }
  results.sort((a, b) => b.score - a.score || a.etaMinutes - b.etaMinutes);
  if (filters.sortBy === 'distance') results.sort((a, b) => a.distanceKm - b.distanceKm || b.score - a.score);
  else if (filters.sortBy === 'rating') results.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || (b.ratingCount ?? 0) - (a.ratingCount ?? 0));
  else if (filters.sortBy === 'eta') results.sort((a, b) => a.etaMinutes - b.etaMinutes || b.score - a.score);
  const limit = filters.limit ?? 8;
  const offset = filters.offset ?? 0;
  const { modeled, unmodeled } = splitAllergens(profile.allergens);
  const cityName = known ? known.city : loc.city;
  lap('score');
  return {
    /** step timings (ms) for the Server-Timing header */
    _timings: mark,
    city: cityName,
    requestedCity: known && loc.city !== known.city ? loc.city : undefined,
    /** true = Twiggy has catalogue restaurant menus in this city. false = only Twiggy Mart (own catalogue) is orderable here. */
    cityFound: !!known,
    storeOnly: !known,
    deliverable,
    deliveryCity: deliveryCity(user) || null,
    nearbyCities: near,
    totalRestaurants: results.length,
    offset,
    message: known
      ? results.length ? `Found ${results.length} result(s) in ${cityName}.` : `Nothing in ${cityName} matches all constraints.`
      : `Twiggy has no partner restaurant menus in ${cityName} yet — there is no real menu data for it (restaurant menus: ${cities.map((c) => c.city).join(', ')}; we never substitute another city). ${results.length ? "Twiggy Mart (Twiggy's own catalogue) can deliver here." : storeAllowed(user) ? 'Nothing in Twiggy Mart matches either.' : ''}`,
    availableCities: known ? ([] as string[]) : cities.map((c) => c.city),
    appliedConstraints: {
      diet: user.diet,
      allergens: [...modeled, ...unmodeled],
      cuisinesMatched: cuisineNames,
      queryTokens: toks,
      maxPrice: filters.maxPrice ?? null,
      spice: { min: filters.minSpice ?? null, max: filters.maxSpice ?? null },
      maxEtaMinutes: filters.maxEtaMinutes ?? null,
    },
    restaurants: results.slice(offset, offset + limit),
    totalMatchingDishes: results.reduce((s, r) => s + r.matchCount, 0),
  };
}

// ---------------------------------------------------------------------------
// Restaurant / menu / dish
// ---------------------------------------------------------------------------
export async function getRestaurant(user: LeanUser | null, restaurantId: string) {
  const r = await Restaurant.findOne({ restaurantId }).lean();
  if (!servedRestaurant(r)) throw Errors.notFound('Restaurant');
  let loc: CustomerLocation | null = null;
  if (user) {
    try {
      loc = resolveLocation(user, r.city);
    } catch {
      loc = null;
    }
  }
  const problem = user ? deliverabilityProblem(user, r as any) : null;
  const orderableDishes = await Dish.countDocuments({ restaurantId: r.restaurantId, inStock: { $ne: false }, isAddOn: false });
  const view = restaurantView(r, loc);
  // Google Routes API travel time — only when BOTH ends have real coordinates and a key is configured.
  const c = (r as any).coordinates;
  if (c && typeof c.lat === 'number' && loc && typeof loc.lat === 'number' && typeof loc.lng === 'number') {
    const route = await routeMinutes({ lat: loc.lat, lng: loc.lng }, c);
    if (route) Object.assign(view, { distanceKm: route.km, distanceMethod: 'routes_api', etaMinutes: (r.prepTimeMinutes ?? 15) + route.minutes });
  }
  return { ...view, state: r.state, menuSections: r.menuSections ?? [], provenance: r.provenance ?? null, deliverable: !problem, deliveryNote: problem, orderableDishes, ordering: orderableDishes > 0 && isOpenNowSafe(r) ? 'available' : 'unavailable' };
}

export const MenuFiltersSchema = z.object({
  restaurantId: z.string().min(3).max(40),
  query: z.string().max(120).optional(),
  cuisine: z.string().max(60).optional(),
  maxPrice: z.number().min(0).optional(),
  minSpice: z.number().int().min(0).max(3).optional(),
  maxSpice: z.number().int().min(0).max(3).optional(),
  includeUnavailable: z.boolean().optional().describe('Also list dishes blocked for this user (marked, cannot be ordered)'),
  excludeAllergens: z.array(z.string().max(40)).max(12).optional().describe('Allergies stated in the conversation, checked like profile allergies (unknown data = unverified, never safe)'),
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(200).optional(),
});
export type MenuFilters = z.infer<typeof MenuFiltersSchema>;

export async function getMenu(user: LeanUser, f: MenuFilters) {
  const r = await Restaurant.findOne({ restaurantId: f.restaurantId }).lean();
  if (!servedRestaurant(r)) throw Errors.notFound('Restaurant');
  const loc = (() => {
    try {
      return resolveLocation(user, r.city);
    } catch {
      return null;
    }
  })();
  const rv = { ...restaurantView(r, loc), deliverable: !deliverabilityProblem(user, r as any) };
  const q: Record<string, any> = { restaurantId: f.restaurantId, isAddOn: false };
  if (f.maxPrice !== undefined) q.price = { $lte: f.maxPrice };
  if (f.minSpice !== undefined || f.maxSpice !== undefined) {
    q.spiceLevel = {};
    if (f.minSpice !== undefined) q.spiceLevel.$gte = f.minSpice;
    if (f.maxSpice !== undefined) q.spiceLevel.$lte = f.maxSpice;
  }
  if (f.cuisine) {
    const names = await resolveCuisines(f.cuisine);
    if (names.length) q.cuisines = { $in: names };
  }
  const toks = tokens(f.query);
  if (toks.length) q.$or = toks.flatMap((t) => [{ nameKey: { $regex: wordRe(t) } }, { category: { $regex: wordRe(t), $options: 'i' } }]);

  const all = await Dish.find(q).lean();
  const profile = effectiveProfile(user, f.excludeAllergens);
  let hiddenForSafety = 0;
  const views: DishView[] = [];
  for (const d of all) {
    const safety = evaluateDishSafety(profile, d as any);
    if (safety.verdict === 'blocked') {
      hiddenForSafety++;
      if (!f.includeUnavailable) continue;
    }
    views.push(dishView(d, safety, etaMinutes(d.prepTimeMinutes ?? 15, rv.distanceKm)));
  }
  views.sort((a, b) => {
    const sa = a.safety.verdict === 'blocked' ? 1 : 0;
    const sb = b.safety.verdict === 'blocked' ? 1 : 0;
    if (toks.length) {
      const ta = tokenScore({ name: a.name, category: a.category }, toks);
      const tb = tokenScore({ name: b.name, category: b.category }, toks);
      if (ta !== tb) return tb - ta;
    }
    return sa - sb || a.category.localeCompare(b.category) || (b.ratingCount ?? 0) - (a.ratingCount ?? 0);
  });
  const offset = f.offset ?? 0;
  const limit = f.limit ?? 60;
  return {
    restaurant: rv,
    totalDishes: views.length,
    hiddenForSafety: f.includeUnavailable ? 0 : hiddenForSafety,
    offset,
    dishes: views.slice(offset, offset + limit),
  };
}

export async function getDish(user: LeanUser | null, dishId: string) {
  const d = await Dish.findOne({ dishId }).lean();
  if (!d || !servedRestaurant(d)) throw Errors.notFound('Dish');
  const safety = user ? evaluateDishSafety(effectiveProfile(user), d as any) : { verdict: 'unverified' as const, reasons: [], unverifiedAllergens: [] };
  return { ...dishView(d, safety), dietReason: d.dietReason, allergens: d.allergens, sourceDatasetId: d.sourceDatasetId };
}

function isOpenNowSafe(r: any) {
  return r.isOpen !== false;
}

// ---------------------------------------------------------------------------
// Universal dish search: any food, case-insensitive, partial ("panee" → "Paneer Tikka", "dosa" → "Masala Dosa")
// ---------------------------------------------------------------------------
export const DishSearchSchema = z.object({
  q: z.string().trim().max(80).optional().describe('Dish, product or category words; omit to search by filters only'),
  category: z.string().max(40).optional().describe('Exact category, e.g. "Fresh Fruits"'),
  city: z.string().max(60).optional(),
  vegOnly: z.boolean().optional(),
  dietFilter: z.enum(['veg', 'egg', 'nonveg']).optional(),
  maxPrice: z.number().min(0).optional(),
  minSpice: z.number().int().min(0).max(3).optional(),
  maxSpice: z.number().int().min(0).max(3).optional(),
  excludeAllergens: z.array(z.string().max(40)).max(12).optional().describe('Extra allergens to exclude in addition to the profile'),
  limit: z.number().int().min(1).max(60).optional(),
  offset: z.number().int().min(0).max(1000).optional(),
  sort: z.enum(['relevance', 'price', 'rating']).optional().describe('price = cheapest first'),
});

export async function searchDishes(user: LeanUser, f: z.infer<typeof DishSearchSchema>) {
  await ensureStoreCatalog();
  const loc0 = resolveLocation(user, f.city);
  const known = matchServedCity(loc0.city, await listCities());
  const loc = known ? resolveLocation(user, known.city) : loc0;
  const needle = (f.q ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const re = escapeRegex(needle);
  // this city's restaurant menus (if Twiggy has any here) + Twiggy Mart, Twiggy's own catalogue (every city)
  const keys = [...(known ? [known.cityKey] : []), ...(storeAllowed(user) ? [STORE_CITY_KEY] : [])];
  // every word must match the name, category or cuisine (any order, partial, case-insensitive; "fruit" finds "Fresh Fruits")
  const words = needle.split(' ').filter(Boolean).map((w) => escapeRegex(w.length > 3 ? w.replace(/(es|s)$/, '') : w));
  const q: Record<string, any> = { cityKey: { $in: keys }, isAddOn: false };
  if (words.length) q.$and = words.map((w) => ({ $or: [{ nameKey: { $regex: w } }, { category: { $regex: w, $options: 'i' } }, { cuisines: { $regex: w, $options: 'i' } }] }));
  if (f.category) q.category = f.category;
  const profile = effectiveProfile(user, f.excludeAllergens);
  if (f.maxPrice !== undefined) q.price = { $lte: f.maxPrice };
  if (f.minSpice !== undefined || f.maxSpice !== undefined) {
    q.spiceLevel = {};
    if (f.minSpice !== undefined) q.spiceLevel.$gte = f.minSpice;
    if (f.maxSpice !== undefined) q.spiceLevel.$lte = f.maxSpice;
  }
  const want = f.vegOnly ? 'veg' : f.dietFilter;
  // same search without the safety filter (but with the user's own filters) → how many were hidden for safety
  const unsafeQ: Record<string, any> = { ...q, ...(want ? { diet: want } : {}) };
  Object.assign(q, dishSafetyMongoFilter(profile)); // diet + "contains" allergens are excluded in the query itself
  if (want) {
    const allowed: string[] = q.diet?.$in ?? ['veg', 'egg', 'nonveg'];
    q.diet = { $in: allowed.filter((d) => d === want) };
  }
  // in-memory city catalogue (same filter objects as the database query)
  const [safeRows, unsafeRows] = await Promise.all([dishesForQuery(q), dishesForQuery(unsafeQ)]);
  const rows = safeRows.slice(0, 400);
  const totalUnfiltered = unsafeRows.length;
  const totalSafe = safeRows.length;
  const rests = new Map((await restaurantsForCities(keys)).map((r) => [r.restaurantId, r]));
  // profile computed above (includes the extra excluded allergens)
  let hiddenForSafety = Math.max(0, totalUnfiltered - totalSafe);
  // with words: names that start with / contain them first. Filters only ("spicy veg food"): proper dishes before drinks, breads and sides
  const SIDE = /\b(soda|juice|shake|lassi|tea|coffee|water|drink|beverages?|roti|naan|kulcha|papad|raita|chutney|salad|curd|sides?|add[- ]?ons?|extras?)\b/i;
  const rank = (name: string, d?: any) => (!needle ? (SIDE.test(`${name} ${d?.category ?? ''}`) ? 3 : 0) : words.every((w) => new RegExp(w, 'i').test(d?.category ?? '')) ? (words.some((w) => new RegExp(`\\b${w}`).test(name)) ? 0 : 0.5) : name.startsWith(needle) ? 0.75 : new RegExp(`\\b${re}`).test(name) ? 1 : name.includes(needle) ? 2 : 3);
  const out = [];
  for (const d of rows) {
    const r = rests.get(d.restaurantId);
    if (!r) continue;
    const safety = evaluateDishSafety(profile, d as any);
    if (safety.verdict === 'blocked') {
      hiddenForSafety++;
      continue;
    }
    const rv = restaurantView(r, loc);
    const open = isOpenNow(r);
    out.push({
      ...dishView(d, safety, etaMinutes(d.prepTimeMinutes ?? 15, rv.distanceKm)),
      /** unknown allergen data for an allergy you avoid = "unverified" — never presented as safe */
      allergenUnverified: safety.verdict === 'unverified',
      available: d.inStock !== false && open,
      availability: d.inStock === false ? 'out_of_stock' : open ? 'available' : 'restaurant_closed',
      restaurant: { restaurantId: rv.restaurantId, name: rv.name, locality: rv.locality, isOpen: open, rating: rv.rating, distanceKm: rv.distanceKm, kind: rv.kind },
      _rank: rank(String(d.nameKey ?? d.name.toLowerCase()), d),
    });
  }
  if (f.sort === 'price') out.sort((a, b) => Number(b.available) - Number(a.available) || a.price - b.price);
  else if (f.sort === 'rating') out.sort((a, b) => Number(b.available) - Number(a.available) || (b.rating ?? 0) - (a.rating ?? 0));
  else out.sort((a, b) => a._rank - b._rank || (f.minSpice !== undefined ? b.spiceLevel - a.spiceLevel : 0) || Number(b.available) - Number(a.available) || (b.rating ?? 0) - (a.rating ?? 0) || (b.ratingCount ?? 0) - (a.ratingCount ?? 0) || a.price - b.price);
  const offset = f.offset ?? 0;
  const limit = f.limit ?? 30;
  const city = known ? known.city : loc0.city;
  return {
    city,
    cityFound: !!known,
    storeOnly: !known,
    notice: known ? null : `Twiggy has no partner restaurant menus in ${city} yet — showing Twiggy Mart (Twiggy's own catalogue).`,
    query: f.q ?? '',
    total: out.length,
    hiddenForSafety,
    dishes: out.slice(offset, offset + limit).map(({ _rank, ...d }) => d),
    message: out.length ? `${out.length} item(s) matching "${f.q ?? 'your filters'}" for ${city}.` : `Nothing matching "${f.q ?? 'your filters'}" for ${city}${hiddenForSafety ? ` (${hiddenForSafety} hidden by your diet/allergy settings)` : ''}.`,
  };
}
