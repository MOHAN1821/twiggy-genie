import { Router } from 'express';
import { requireAuth, uid } from '../middleware/auth.js';
import { coerceQuery, parse } from '../middleware/validate.js';
import { DishSearchSchema, MenuFiltersSchema, SearchFiltersSchema, searchDishes, getDish, getMenu, getRestaurant, listCuisines, supportedCitiesWithCounts, loadUser, searchRestaurants } from '../services/catalogService.js';
import { Dataset } from '../models/Dataset.js';
import { Restaurant } from '../models/Restaurant.js';
import { cityKey } from '../domain/city.js';
import { Dish } from '../models/Dish.js';
import { STORE_CATEGORIES, STORE_ID, ensureStoreCatalog } from '../services/storeCatalog.js';
import { escapeRegex } from '../utils/ids.js';
import { z } from 'zod';

export const metaRouter = Router();
metaRouter.get('/cities', async (_req, res) => res.json({ ok: true, cities: await supportedCitiesWithCounts() })); // exactly the six supported cities
metaRouter.get('/cuisines', async (_req, res) => {
  const cuisines = await listCuisines();
  res.json({ ok: true, count: cuisines.length, cuisines });
});
/** Areas/localities known for a city (from restaurant data) — used by the address search box. */
metaRouter.get('/localities', async (req, res) => {
  const city = String(req.query.city ?? '').slice(0, 60);
  if (!city) return res.json({ ok: true, localities: [] });
  const list = ((await Restaurant.distinct('locality', { cityKey: cityKey(city) })) as string[]).filter(Boolean).sort((a, b) => a.localeCompare(b));
  res.json({ ok: true, localities: list.slice(0, 300) });
});
/** Twiggy Mart catalogue: search by name and/or category (partial, case-insensitive). */
metaRouter.get('/store/items', async (req, res) => {
  const f = parse(z.object({ q: z.string().trim().max(80).optional(), category: z.string().trim().max(40).optional() }), req.query);
  await ensureStoreCatalog();
  const query: Record<string, any> = { restaurantId: STORE_ID };
  if (f.q) query.$or = [{ nameKey: { $regex: escapeRegex(f.q.toLowerCase()) } }, { category: { $regex: escapeRegex(f.q), $options: 'i' } }];
  if (f.category) query.category = { $regex: `^${escapeRegex(f.category)}`, $options: 'i' };
  const items = await Dish.find(query).sort({ category: 1, name: 1 }).lean();
  res.json({
    ok: true,
    store: 'Twiggy Mart',
    categories: STORE_CATEGORIES,
    count: items.length,
    items: items.map((d) => ({ item_id: d.itemId, dishId: d.dishId, name: d.name, category: d.category, unit: d.unit, price: d.price, currency: 'INR', inStock: d.inStock !== false, diet: d.diet })),
  });
});
metaRouter.get('/dataset', async (_req, res) => {
  const ds = await Dataset.find().select('-__v').lean();
  res.json({ ok: true, datasets: ds });
});

export const restaurantRouter = Router();
restaurantRouter.use(requireAuth);
restaurantRouter.get('/', async (req, res) => {
  const filters = parse(SearchFiltersSchema, coerceQuery(req.query as any));
  const t0 = Date.now();
  const user = await loadUser(uid(req));
  const t1 = Date.now();
  const { _timings, ...r } = await searchRestaurants(user, filters);
  res.setHeader('Server-Timing', [`user;dur=${t1 - t0}`, ..._timings.map(([k, v]) => `${k};dur=${v}`), `search;dur=${Date.now() - t1}`].join(', ')); // visible in browser dev tools
  res.json({ ok: true, ...r });
});
restaurantRouter.get('/:id', async (req, res) => {
  const user = await loadUser(uid(req));
  res.json({ ok: true, restaurant: await getRestaurant(user, req.params.id) });
});
restaurantRouter.get('/:id/menu', async (req, res) => {
  const f = parse(MenuFiltersSchema, { ...coerceQuery(req.query as any), restaurantId: req.params.id });
  const user = await loadUser(uid(req));
  res.json({ ok: true, ...(await getMenu(user, f)) });
});

export const dishRouter = Router();
dishRouter.use(requireAuth);
/** Any food, partial and case-insensitive, across every menu in the delivery city. */
dishRouter.get('/search', async (req, res) => {
  const f = parse(DishSearchSchema, coerceQuery(req.query as any));
  const user = await loadUser(uid(req));
  res.json({ ok: true, ...(await searchDishes(user, f)) });
});
dishRouter.get('/:id', async (req, res) => {
  const user = await loadUser(uid(req));
  res.json({ ok: true, dish: await getDish(user, req.params.id) });
});
