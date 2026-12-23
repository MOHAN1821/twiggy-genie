/**
 * Twiggy Mart — Twiggy's own multi-category catalogue (fresh fruits, cakes & bakery, meals, beverages,
 * daily groceries). Unlike restaurant menus (which belong to restaurants), these items and prices are
 * set by Twiggy itself, so they are listed as Twiggy's own products, available in every city.
 * Orders for them go through Twiggy's own FIFO order queue. No third party is involved or claimed.
 *
 * Allergens: single-ingredient fresh produce is declared free of the 10 tracked allergens; for everything
 * else only obvious ingredients are declared, and the rest stays "unknown" (allergic users must acknowledge).
 */
import { Restaurant } from '../models/Restaurant.js';
import { Dish } from '../models/Dish.js';
import { ALLERGEN_KEYS, classifyCuisines } from '../domain/classify.js';
import { logger } from '../utils/logger.js';

export const STORE_ID = 'twiggy_mart';
export const STORE_CITY = 'All India';
export const STORE_CITY_KEY = 'all';
export const STORE_CATEGORIES = ['Fresh Fruits', 'Cakes & Bakery', 'Meals', 'Beverages', 'Daily Groceries'] as const;
export type StoreCategory = (typeof STORE_CATEGORIES)[number];
export const isStoreId = (restaurantId: string | null | undefined) => restaurantId === STORE_ID;

type A = (typeof ALLERGEN_KEYS)[number];
export interface StoreItem {
  item_id: string;
  name: string;
  category: StoreCategory;
  unit: string;
  price: number;
  diet: 'veg' | 'egg' | 'nonveg';
  jain?: 'yes' | 'no';
  /** 'produce' = single ingredient, declared free of all tracked allergens */
  contains: A[] | 'produce';
  prep: number;
}

export const STORE_ITEMS: StoreItem[] = [
  // Fresh fruits
  { item_id: 'TM-FRU-001', name: 'Banana (Robusta)', category: 'Fresh Fruits', unit: '1 dozen', price: 60, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  { item_id: 'TM-FRU-002', name: 'Apple (Shimla)', category: 'Fresh Fruits', unit: '1 kg', price: 180, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  { item_id: 'TM-FRU-003', name: 'Orange (Nagpur)', category: 'Fresh Fruits', unit: '1 kg', price: 90, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  { item_id: 'TM-FRU-004', name: 'Pomegranate', category: 'Fresh Fruits', unit: '1 kg', price: 200, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  { item_id: 'TM-FRU-005', name: 'Papaya', category: 'Fresh Fruits', unit: '1 pc (approx. 1 kg)', price: 60, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  { item_id: 'TM-FRU-006', name: 'Green Grapes', category: 'Fresh Fruits', unit: '500 g', price: 80, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  { item_id: 'TM-FRU-007', name: 'Watermelon', category: 'Fresh Fruits', unit: '1 pc (approx. 2.5 kg)', price: 70, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  { item_id: 'TM-FRU-008', name: 'Guava', category: 'Fresh Fruits', unit: '500 g', price: 50, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  // Cakes & bakery
  { item_id: 'TM-BAK-001', name: 'Black Forest Cake', category: 'Cakes & Bakery', unit: '500 g', price: 450, diet: 'egg', contains: ['gluten', 'dairy', 'egg'], prep: 10 },
  { item_id: 'TM-BAK-002', name: 'Chocolate Truffle Cake', category: 'Cakes & Bakery', unit: '500 g', price: 550, diet: 'egg', contains: ['gluten', 'dairy', 'egg'], prep: 10 },
  { item_id: 'TM-BAK-003', name: 'Eggless Pineapple Cake', category: 'Cakes & Bakery', unit: '500 g', price: 420, diet: 'veg', contains: ['gluten', 'dairy'], prep: 10 },
  { item_id: 'TM-BAK-004', name: 'Whole Wheat Bread', category: 'Cakes & Bakery', unit: '400 g', price: 50, diet: 'veg', contains: ['gluten'], prep: 5 },
  { item_id: 'TM-BAK-005', name: 'Plum Cake', category: 'Cakes & Bakery', unit: '400 g', price: 220, diet: 'egg', contains: ['gluten', 'dairy', 'egg', 'tree_nuts'], prep: 5 },
  { item_id: 'TM-BAK-006', name: 'Butter Croissant', category: 'Cakes & Bakery', unit: '2 pcs', price: 120, diet: 'veg', contains: ['gluten', 'dairy'], prep: 5 },
  // Meals
  { item_id: 'TM-MEA-001', name: 'Veg Thali', category: 'Meals', unit: '1 plate', price: 180, diet: 'veg', contains: ['dairy', 'gluten'], prep: 20 },
  { item_id: 'TM-MEA-002', name: 'Dal Khichdi', category: 'Meals', unit: '1 bowl (450 g)', price: 140, diet: 'veg', contains: ['dairy'], prep: 15 },
  { item_id: 'TM-MEA-003', name: 'Rajma Chawal', category: 'Meals', unit: '1 bowl (450 g)', price: 150, diet: 'veg', contains: [], prep: 15 },
  { item_id: 'TM-MEA-004', name: 'Curd Rice', category: 'Meals', unit: '1 bowl (400 g)', price: 110, diet: 'veg', contains: ['dairy'], prep: 10 },
  { item_id: 'TM-MEA-005', name: 'Chicken Biryani', category: 'Meals', unit: '1 portion (500 g)', price: 250, diet: 'nonveg', contains: ['dairy'], prep: 25 },
  // Beverages
  { item_id: 'TM-BEV-001', name: 'Tender Coconut Water', category: 'Beverages', unit: '1 nut', price: 60, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  { item_id: 'TM-BEV-002', name: 'Masala Buttermilk', category: 'Beverages', unit: '500 ml', price: 30, diet: 'veg', contains: ['dairy'], prep: 5 },
  { item_id: 'TM-BEV-003', name: 'Mango Lassi', category: 'Beverages', unit: '200 ml', price: 40, diet: 'veg', contains: ['dairy'], prep: 5 },
  { item_id: 'TM-BEV-004', name: 'Cold Coffee', category: 'Beverages', unit: '250 ml', price: 90, diet: 'veg', contains: ['dairy'], prep: 5 },
  { item_id: 'TM-BEV-005', name: 'Orange Juice', category: 'Beverages', unit: '1 litre', price: 130, diet: 'veg', contains: [], prep: 5 },
  { item_id: 'TM-BEV-006', name: 'Packaged Drinking Water', category: 'Beverages', unit: '1 litre', price: 20, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  // Daily groceries
  { item_id: 'TM-GRO-001', name: 'Toned Milk', category: 'Daily Groceries', unit: '500 ml', price: 28, diet: 'veg', contains: ['dairy'], prep: 5 },
  { item_id: 'TM-GRO-002', name: 'Fresh Curd', category: 'Daily Groceries', unit: '400 g', price: 45, diet: 'veg', contains: ['dairy'], prep: 5 },
  { item_id: 'TM-GRO-003', name: 'Farm Eggs', category: 'Daily Groceries', unit: '6 pcs', price: 48, diet: 'egg', contains: ['egg'], prep: 5 },
  { item_id: 'TM-GRO-004', name: 'Paneer', category: 'Daily Groceries', unit: '200 g', price: 90, diet: 'veg', contains: ['dairy'], prep: 5 },
  { item_id: 'TM-GRO-005', name: 'Basmati Rice', category: 'Daily Groceries', unit: '1 kg', price: 140, diet: 'veg', jain: 'yes', contains: [], prep: 5 },
  { item_id: 'TM-GRO-006', name: 'Whole Wheat Atta', category: 'Daily Groceries', unit: '5 kg', price: 270, diet: 'veg', jain: 'yes', contains: ['gluten'], prep: 5 },
  { item_id: 'TM-GRO-007', name: 'Toor Dal', category: 'Daily Groceries', unit: '1 kg', price: 160, diet: 'veg', jain: 'yes', contains: [], prep: 5 },
  { item_id: 'TM-GRO-008', name: 'Sunflower Oil', category: 'Daily Groceries', unit: '1 litre', price: 150, diet: 'veg', jain: 'yes', contains: [], prep: 5 },
  { item_id: 'TM-GRO-009', name: 'Sugar', category: 'Daily Groceries', unit: '1 kg', price: 48, diet: 'veg', jain: 'yes', contains: [], prep: 5 },
  { item_id: 'TM-GRO-010', name: 'Onion', category: 'Daily Groceries', unit: '1 kg', price: 40, diet: 'veg', jain: 'no', contains: 'produce', prep: 5 },
  { item_id: 'TM-GRO-011', name: 'Tomato', category: 'Daily Groceries', unit: '1 kg', price: 35, diet: 'veg', jain: 'yes', contains: 'produce', prep: 5 },
  { item_id: 'TM-GRO-012', name: 'Potato', category: 'Daily Groceries', unit: '1 kg', price: 30, diet: 'veg', jain: 'no', contains: 'produce', prep: 5 },
];

export const dishIdFor = (itemId: string) => itemId.toLowerCase().replace(/-/g, '_');
export const STORE_NOTICE = "Twiggy Mart is Twiggy's own catalogue: items and prices are set by Twiggy.";

let ensured: Promise<void> | null = null;

/** Create/refresh Twiggy Mart and its items (idempotent; runs once per process). */
export function ensureStoreCatalog(): Promise<void> {
  ensured ??= (async () => {
    await Restaurant.updateOne(
      { restaurantId: STORE_ID },
      {
        $set: {
          name: 'Twiggy Mart',
          city: STORE_CITY,
          cityKey: STORE_CITY_KEY,
          state: '',
          locality: '',
          cuisines: [...STORE_CATEGORIES],
          rating: null,
          ratingCount: 0,
          medianDishPrice: [...STORE_ITEMS].sort((a, b) => a.price - b.price)[Math.floor(STORE_ITEMS.length / 2)].price,
          dishCount: STORE_ITEMS.length,
          prepTimeMinutes: 10,
          vegOnly: false,
          isOpen: true,
          coordinates: null,
          description: STORE_NOTICE,
          menuSections: [...STORE_CATEGORIES],
          provenance: { datasetId: 'twiggy-mart-catalogue-v1', sourceName: 'Twiggy Mart (Twiggy catalogue)', official: false, inferredFields: [], license: 'Twiggy' },
          isStore: true,
        },
      },
      { upsert: true },
    );
    await Dish.bulkWrite(
      STORE_ITEMS.map((it) => ({
        updateOne: {
          filter: { dishId: dishIdFor(it.item_id) },
          update: {
            $set: {
              restaurantId: STORE_ID,
              cityKey: STORE_CITY_KEY,
              name: it.name,
              nameKey: it.name.toLowerCase(),
              category: it.category,
              price: it.price,
              unit: it.unit,
              itemId: it.item_id,
              rating: null,
              ratingCount: 0,
              diet: it.diet,
              dietReason: 'Declared in the Twiggy Mart catalogue',
              jain: it.jain ?? (it.diet === 'veg' ? 'unknown' : 'no'),
              allergens: Object.fromEntries(ALLERGEN_KEYS.map((k) => [k, it.contains === 'produce' ? 'free' : it.contains.includes(k) ? 'contains' : 'unknown'])),
              allergenTags: it.contains === 'produce' ? [] : it.contains,
              allergenSource: it.contains === 'produce' ? 'official' : 'inferred',
              spiceLevel: 0,
              // store category + the same cuisine classifier as restaurant dishes (Chicken Biryani -> Biryani)
              cuisines: [...new Set([it.category, ...classifyCuisines(it.name, it.category)])],
              prepTimeMinutes: it.prep,
              isAddOn: false,
              inStock: true,
              description: `${it.unit} · Twiggy Mart`,
              sourceDatasetId: 'twiggy-mart-catalogue-v1',
            },
          },
          upsert: true,
        },
      })),
    );
    await Dish.deleteMany({ restaurantId: STORE_ID, dishId: { $nin: STORE_ITEMS.map((i) => dishIdFor(i.item_id)) } });
    (await import('./catalogCache.js')).invalidateCatalogData();
  })().catch((e) => {
    ensured = null;
    throw e;
  });
  return ensured;
}

/** Remove the old "Twiggy Prototype Kitchen" demo records (and carts holding them) from earlier versions. */
export async function removeLegacyDemoKitchens() {
  const { Cart } = await import('../models/Cart.js');
  const r = await Restaurant.deleteMany({ restaurantId: /^demo_/ });
  const d = await Dish.deleteMany({ restaurantId: /^demo_/ });
  const c = await Cart.updateMany({ restaurantId: /^demo_/ }, { $set: { items: [], restaurantId: null }, $inc: { version: 1 } });
  if (r.deletedCount || d.deletedCount) logger.info({ restaurants: r.deletedCount, dishes: d.deletedCount, carts: c.modifiedCount }, 'removed legacy demo kitchen records');
  return { restaurants: r.deletedCount, dishes: d.deletedCount, carts: c.modifiedCount };
}
