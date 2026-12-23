/**
 * npm run cities:verify — real restaurant/menu counts per supported city in the database MONGODB_URI points at,
 * and any records outside the served cities.(never served by the API). Read-only unless --prune is passed.
 */
import 'dotenv/config';
import mongoose from 'mongoose';
import { Restaurant } from '../backend/src/models/Restaurant.js';
import { Dish } from '../backend/src/models/Dish.js';
import { SUPPORTED_CITIES, SUPPORTED_CITY_KEYS } from '../backend/src/domain/supportedCities.js';

const uri = process.env.MONGODB_URI;
if (!uri) {
  console.error('Set MONGODB_URI (your .env) first.');
  process.exit(1);
}
await mongoose.connect(uri);
const rows: Array<Record<string, string | number>> = [];
for (const c of SUPPORTED_CITIES) {
  const restaurants = await Restaurant.countDocuments({ cityKey: c.cityKey });
  const dishes = await Dish.countDocuments({ cityKey: c.cityKey, isAddOn: { $ne: true } });
  rows.push({ city: c.city, state: c.state, restaurants, dishes, status: restaurants ? 'partner menus' : 'no menu data (Twiggy Mart only)' });
}
console.table(rows);
const totR = rows.reduce((n, r) => n + Number(r.restaurants), 0);
const totD = rows.reduce((n, r) => n + Number(r.dishes), 0);
const mart = await Restaurant.countDocuments({ cityKey: 'all' });
const martItems = mart ? await Dish.countDocuments({ cityKey: 'all' }) : 0;
console.log(`TOTAL: ${rows.filter((r) => Number(r.restaurants) > 0).length} cities, ${totR} restaurants, ${totD} dishes` + (mart ? `  (+ Twiggy Mart grocery store: ${martItems} items, not counted as a restaurant)` : ''));
const other = await Restaurant.aggregate([{ $match: { cityKey: { $nin: [...SUPPORTED_CITY_KEYS, 'all'] } } }, { $group: { _id: '$city', n: { $sum: 1 } } }, { $sort: { n: -1 } }]);
if (other.length) {
  console.log(`Records outside the served cities (never served): ${other.map((o) => `${o._id} ${o.n}`).join(', ')}`);
  if (process.argv.includes('--prune')) {
    const keys = [...SUPPORTED_CITY_KEYS, 'all'];
    const d = await Dish.deleteMany({ cityKey: { $nin: keys } });
    const r = await Restaurant.deleteMany({ cityKey: { $nin: keys } });
    console.log(`Pruned ${r.deletedCount} restaurants and ${d.deletedCount} dishes outside the served cities.`);
  } else console.log('Run with --prune to delete them.');
} else console.log('No records outside the served cities.');
await mongoose.disconnect();
