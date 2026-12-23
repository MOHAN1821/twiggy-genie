import { Schema, model, type InferSchemaType } from 'mongoose';
import { ALLERGEN_KEYS } from '../domain/classify.js';

const allergenStatus = { type: String, enum: ['contains', 'may_contain', 'unknown', 'free'], default: 'unknown' };
const AllergenSchema = new Schema(Object.fromEntries(ALLERGEN_KEYS.map((k) => [k, allergenStatus])), { _id: false });

const DishSchema = new Schema(
  {
    dishId: { type: String, required: true, unique: true },
    restaurantId: { type: String, required: true, index: true },
    cityKey: { type: String, required: true },
    name: { type: String, required: true },
    nameKey: { type: String, required: true },
    category: { type: String, default: '' },
    price: { type: Number, required: true, min: 0 },
    rating: { type: Number, default: null },
    ratingCount: { type: Number, default: 0 },
    diet: { type: String, enum: ['veg', 'egg', 'nonveg', 'unknown'], required: true },
    dietReason: { type: String, default: '' },
    jain: { type: String, enum: ['yes', 'no', 'unknown'], default: 'unknown' },
    allergens: { type: AllergenSchema, default: () => ({}) },
    spiceLevel: { type: Number, min: 0, max: 3, default: 1 },
    sourceSpiceLevel: { type: Number, min: 0, max: 10 }, // the dataset's own spice_level (official data: 0–5), shown as-is
    cuisines: { type: [String], default: [] },
    prepTimeMinutes: { type: Number, default: 15 },
    isAddOn: { type: Boolean, default: false },
    inStock: { type: Boolean, default: true },
    description: { type: String, default: null },
    allergenTags: { type: [String], default: [] },
    allergenSource: { type: String, enum: ['official', 'inferred'], default: 'inferred' },
    /** Twiggy Mart items: catalogue id (e.g. TM-FRU-001) and pack size (e.g. "1 kg") */
    itemId: { type: String, default: null },
    unit: { type: String, default: null },
    sourceDatasetId: { type: String, default: null },
  },
  { timestamps: false },
);
DishSchema.index({ cityKey: 1, diet: 1, price: 1 });
DishSchema.index({ cityKey: 1, cuisines: 1 });
DishSchema.index({ restaurantId: 1, price: 1 });
DishSchema.index({ cityKey: 1, nameKey: 1 });

export type DishT = InferSchemaType<typeof DishSchema>;
export const Dish = model('Dish', DishSchema);
