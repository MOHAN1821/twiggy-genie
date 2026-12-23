import { Schema, model, type InferSchemaType, type HydratedDocument } from 'mongoose';

const CartItemSchema = new Schema(
  {
    dishId: { type: String, required: true },
    name: { type: String, required: true },
    unitPrice: { type: Number, required: true },
    quantity: { type: Number, required: true, min: 1, max: 20 },
    // group orders: who added this line (null = the cart owner)
    addedBy: { type: { userId: String, name: String }, default: null, _id: false },
  },
  { _id: false },
);

/** Exactly one cart per user (unique userId). `version` increments on every mutation. */
const CartSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
    restaurantId: { type: String, default: null },
    items: { type: [CartItemSchema], default: [] },
    version: { type: Number, default: 0 },
    // group order share link (random, revocable, expires)
    shareToken: { type: String, default: null },
    shareExpiresAt: { type: Date, default: null },
  },
  { timestamps: true },
);

CartSchema.index({ shareToken: 1 }, { unique: true, partialFilterExpression: { shareToken: { $type: 'string' } } });

export type CartDoc = HydratedDocument<InferSchemaType<typeof CartSchema>>;
export const Cart = model('Cart', CartSchema);
