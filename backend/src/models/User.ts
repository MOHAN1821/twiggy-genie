import { Schema, model, type InferSchemaType, type HydratedDocument } from 'mongoose';

export const DIETS = ['veg', 'nonveg', 'jain', 'eggetarian'] as const;
export type Diet = (typeof DIETS)[number];

export const ADDRESS_TYPES = ['home', 'work', 'other'] as const;

const AddressSchema = new Schema(
  {
    type: { type: String, enum: ADDRESS_TYPES, default: 'home' },
    label: { type: String, default: 'Home', maxlength: 40 },
    house: { type: String, default: '', maxlength: 80 },
    building: { type: String, default: '', maxlength: 120 },
    street: { type: String, default: '', maxlength: 160 },
    landmark: { type: String, default: '', maxlength: 120 },
    /** area / locality — used for delivery-distance estimation */
    locality: { type: String, default: '', maxlength: 80 },
    city: { type: String, required: true, maxlength: 60 },
    state: { type: String, default: '', maxlength: 60 },
    pincode: { type: String, default: '', maxlength: 10 },
    /** legacy single-line address (kept for older records / eval users) */
    line1: { type: String, default: '', maxlength: 200 },
    lat: { type: Number, min: -90, max: 90 },
    lng: { type: Number, min: -180, max: 180 },
    /** true only when the browser actually supplied coordinates with the user's permission */
    fromGeolocation: { type: Boolean, default: false },
    /** optional note for the delivery partner, e.g. "ring the bell twice" */
    instructions: { type: String, default: '', maxlength: 200 },
    isDefault: { type: Boolean, default: false },
  },
  { _id: true, timestamps: true },
);

const UserSchema = new Schema(
  {
    // Phone-first accounts have no email/password; email accounts and eval users have no phone.
    email: { type: String, lowercase: true, trim: true, maxlength: 200 },
    passwordHash: { type: String, select: false },
    /** set when the user opened the verification link sent to `email` */
    emailVerifiedAt: { type: Date, default: null },
    /** E.164, e.g. +919876543210 */
    phone: { type: String, trim: true, maxlength: 16 },
    phoneVerifiedAt: { type: Date, default: null },
    name: { type: String, default: '', maxlength: 80 },
    diet: { type: String, enum: DIETS, default: 'nonveg' },
    /** canonical allergen keys (see domain/classify.ts) plus any raw values we cannot model */
    allergens: { type: [String], default: [] },
    defaultBudget: { type: Number, default: 500, min: 0, max: 100000 },
    city: { type: String, default: '', maxlength: 60 },
    addresses: { type: [AddressSchema], default: [] },
    /** the address food is delivered to right now (may differ from the default address) */
    activeAddressId: { type: Schema.Types.ObjectId, default: null },
    isEvalUser: { type: Boolean, default: false },
    /** G2: past orders before this time are ignored by "your usual" (user cleared their order memory) */
    memoryClearedAt: { type: Date, default: null },
    /** incremented on logout -> invalidates all previously issued JWTs */
    tokenVersion: { type: Number, default: 0 },
  },
  { timestamps: true },
);

// unique only when present (phone users have no email, email users have no phone)
UserSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { email: { $type: 'string' } } });
UserSchema.index({ phone: 1 }, { unique: true, partialFilterExpression: { phone: { $type: 'string' } } });

export type UserDoc = HydratedDocument<InferSchemaType<typeof UserSchema>>;
export const User = model('User', UserSchema);
