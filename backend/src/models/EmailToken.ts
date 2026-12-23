import { Schema, model } from 'mongoose';

/**
 * Single-use email links (verify address, reset password). Only a SHA-256 hash of the random token is stored,
 * so a database leak does not reveal usable links. Documents expire automatically (TTL index).
 */
export const EMAIL_TOKEN_PURPOSES = ['verify', 'reset'] as const;
const EmailTokenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, required: true, index: true },
    purpose: { type: String, enum: EMAIL_TOKEN_PURPOSES, required: true },
    tokenHash: { type: String, required: true, unique: true },
    email: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true },
);
EmailTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const EmailToken = model('EmailToken', EmailTokenSchema);
