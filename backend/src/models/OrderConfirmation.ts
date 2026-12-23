import { Schema, model } from 'mongoose';

/** Server-side state created by preview_order and consumed exactly once by place_order. */
const OrderConfirmationSchema = new Schema(
  {
    confirmationId: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    restaurantId: { type: String, required: true },
    cartVersion: { type: Number, required: true },
    cartHash: { type: String, required: true },
    items: { type: Schema.Types.Mixed, required: true },
    pricing: { type: Schema.Types.Mixed, required: true },
    etaMinutes: { type: Number, required: true },
    distanceKm: { type: Number, required: true },
    budget: { type: Number, default: null },
    requiresHighValueConfirmation: { type: Boolean, default: false },
    requiresAllergenAcknowledgement: { type: Boolean, default: false },
    unverifiedAllergenDishes: { type: Schema.Types.Mixed, default: [] },
    /** allergies stated for this order in the conversation; place_order re-validates with them */
    orderAllergens: { type: [String], default: [] },
    deliveryAddress: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: ['pending', 'used', 'invalidated', 'expired'], default: 'pending' },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
    orderId: { type: String, default: null },
    invalidReason: { type: String, default: null },
  },
  { timestamps: true },
);
// Housekeeping: remove confirmation records 7 days after expiry.
OrderConfirmationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });

export const OrderConfirmation = model('OrderConfirmation', OrderConfirmationSchema);
