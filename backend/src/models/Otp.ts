import { Schema, model } from 'mongoose';

/** One-time login codes. Only a salted hash is stored; documents expire automatically (TTL index). */
const OtpSchema = new Schema(
  {
    phone: { type: String, required: true, index: true },
    codeHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    attempts: { type: Number, default: 0 },
    delivery: { type: String, enum: ['sms', 'dev'], required: true },
  },
  { timestamps: true },
);
OtpSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const Otp = model('Otp', OtpSchema);
