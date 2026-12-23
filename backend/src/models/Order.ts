import { Schema, model, type InferSchemaType, type HydratedDocument } from 'mongoose';

export const ORDER_FLOW = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export const ORDER_STATUSES = [...ORDER_FLOW, 'CANCELLED'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** Cancellation is allowed only before the kitchen starts preparing. */
export const CANCELLABLE: OrderStatus[] = ['PLACED', 'ACCEPTED'];
export const PAYMENT_METHODS = ['cod', 'phonepe', 'gpay', 'paytm', 'upi_qr'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

const OrderSchema = new Schema(
  {
    orderId: { type: String, required: true, unique: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    confirmationId: { type: String, required: true, unique: true },
    restaurantId: { type: String, required: true },
    restaurantName: { type: String, required: true },
    city: { type: String, required: true },
    items: { type: Schema.Types.Mixed, required: true },
    pricing: { type: Schema.Types.Mixed, required: true },
    etaMinutes: { type: Number, required: true },
    distanceKm: { type: Number, required: true },
    deliveryAddress: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: ORDER_STATUSES, default: 'PLACED' },
    statusHistory: { type: [{ status: String, at: Date, _id: false }], default: [] },
    /** planned (simulated) transition times, computed at placement */
    schedule: { type: Schema.Types.Mixed, required: true },
    cancelledReason: { type: String, default: null },
    placedVia: { type: String, enum: ['mcp', 'genie', 'rest'], default: 'rest' },
    /**
     * Payment. method: cod | phonepe | gpay | paytm | upi_qr. status: cod_due → (paid on delivery, not tracked);
     * prepaid: pending → paid | failed; after cancellation: not_required | refund_pending | refunded_demo.
     * mode 'demo' = simulated (no money moves); there is no live gateway integration in this build.
     */
    /**
     * Kitchen FIFO queue (services/orderService: kitchenQueue). An order enters the queue once it is ready
     * (COD at placement, prepaid after payment); the single worker accepts orders strictly in arrival order.
     * state: queued → processing → accepted | skipped (cancelled while waiting) | failed.
     */
    queue: {
      type: { state: String, seq: Number, enqueuedAt: Date, processedAt: Date, attempts: Number, error: String },
      default: null,
      _id: false,
    },
    payment: {
      type: {
        method: String,
        status: String,
        mode: String,
        sessionId: String,
        reference: String,
        attempts: Number,
        paidAt: Date,
        updatedAt: Date,
        note: String,
      },
      default: null,
      _id: false,
    },
  },
  { timestamps: true },
);
OrderSchema.index({ userId: 1, createdAt: -1 });
OrderSchema.index({ status: 1 });
OrderSchema.index({ 'queue.state': 1, 'queue.seq': 1 });

export type OrderDoc = HydratedDocument<InferSchemaType<typeof OrderSchema>>;
export const Order = model('Order', OrderSchema);
