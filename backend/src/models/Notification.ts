import { Schema, model } from 'mongoose';

/** Persisted in-app notifications. `key` makes each lifecycle event notify once (idempotent upsert). */
const NotificationSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    key: { type: String, required: true },
    type: { type: String, required: true }, // order_status | payment | refund
    title: { type: String, required: true, maxlength: 120 },
    body: { type: String, default: '', maxlength: 300 },
    orderId: { type: String, default: null },
    link: { type: String, default: null },
    read: { type: Boolean, default: false },
  },
  { timestamps: true },
);
NotificationSchema.index({ userId: 1, key: 1 }, { unique: true });
NotificationSchema.index({ userId: 1, createdAt: -1 });

export const Notification = model('Notification', NotificationSchema);
