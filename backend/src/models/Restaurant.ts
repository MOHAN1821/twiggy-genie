import { Schema, model, type InferSchemaType } from 'mongoose';

const ProvenanceSchema = new Schema(
  {
    datasetId: String,
    sourceName: String,
    sourceUrl: String,
    sourceFile: String,
    sourceCommit: String,
    retrievedAt: String,
    license: String,
    official: Boolean,
    inferredFields: [String],
  },
  { _id: false },
);

const RestaurantSchema = new Schema(
  {
    restaurantId: { type: String, required: true, unique: true },
    name: { type: String, required: true },
    city: { type: String, required: true },
    cityKey: { type: String, required: true, index: true },
    state: { type: String, default: '' },
    locality: { type: String, default: '' },
    cuisines: { type: [String], default: [] },
    rating: { type: Number, default: null },
    ratingCount: { type: Number, default: 0 },
    medianDishPrice: { type: Number, default: null },
    dishCount: { type: Number, default: 0 },
    prepTimeMinutes: { type: Number, default: 15 },
    vegOnly: { type: Boolean, default: false },
    isOpen: { type: Boolean, default: true },
    openingHours: { type: Schema.Types.Mixed, default: null },
    coordinates: { type: { lat: Number, lng: Number }, default: null, _id: false },
    description: { type: String, default: null },
    imageUrl: { type: String, default: null }, // only when the source dataset provides one
    menuSections: { type: [String], default: [] },
    provenance: { type: ProvenanceSchema, default: null },
    /** Twiggy Mart (Twiggy's own catalogue, every city) — see services/storeCatalog.ts */
    isStore: { type: Boolean, default: false },
  },
  { timestamps: true },
);
RestaurantSchema.index({ cityKey: 1, rating: -1 });
RestaurantSchema.index({ cityKey: 1, cuisines: 1 });

export type RestaurantT = InferSchemaType<typeof RestaurantSchema>;
export const Restaurant = model('Restaurant', RestaurantSchema);
