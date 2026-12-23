import { normalizeAllergenList } from './authService.js';
import { EventEmitter } from 'node:events';
import mongoose from 'mongoose';
import { env } from '../config/env.js';
import { Cart } from '../models/Cart.js';
import { Dish } from '../models/Dish.js';
import { Restaurant } from '../models/Restaurant.js';
import { User } from '../models/User.js';
import { Order, CANCELLABLE, ORDER_FLOW, type OrderStatus, type PaymentMethod } from '../models/Order.js';
import { awaitingPayment, initialPayment, paymentAfterCancel } from './paymentService.js';
import { OrderConfirmation } from '../models/OrderConfirmation.js';
import { evaluateDishSafety } from '../domain/guardrails.js';
import { distanceKm, etaMinutes } from '../domain/eta.js';
import { computePricing, priceLines, type Pricing } from '../domain/pricing.js';
import { AppError, Errors } from '../utils/errors.js';
import { newId } from '../utils/ids.js';
import { logger } from '../utils/logger.js';
import { defaultAddress, deliverabilityProblem, loadUser, resolveLocation, servedRestaurant, type LeanUser } from './catalogService.js';
import { cartHash, getOrCreateCart } from './cartService.js';
import { isOpenNow } from '../domain/hours.js';
import { SequentialProcessor } from './fifoQueue.js';

export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(1000);

export interface Violation {
  code: string;
  message: string;
  dishId?: string;
}

// ---------------------------------------------------------------------------
// Validation shared by preview and place
// ---------------------------------------------------------------------------
async function validateCart(user: LeanUser, cart: { restaurantId?: string | null; items: Array<{ dishId: string; name: string; quantity: number; unitPrice: number }> }) {
  if (!cart.items.length || !cart.restaurantId) throw Errors.unprocessable('CART_EMPTY', 'Your cart is empty');
  const restaurant = await Restaurant.findOne({ restaurantId: cart.restaurantId }).lean();
  if (!servedRestaurant(restaurant)) throw Errors.notFound('Restaurant');
  const dishes = await Dish.find({ dishId: { $in: cart.items.map((i) => i.dishId) } }).lean();
  const byId = new Map(dishes.map((d) => [d.dishId, d]));
  const violations: Violation[] = [];
  const unverified: Array<{ dishId: string; name: string; allergens: string[] }> = [];

  if (!isOpenNow(restaurant)) violations.push({ code: 'RESTAURANT_CLOSED', message: `${restaurant.name} is closed` });
  const outside = deliverabilityProblem(user, restaurant as any);
  if (outside) violations.push({ code: 'OUTSIDE_DELIVERY_AREA', message: outside });
  const lines = cart.items.map((i) => {
    const d = byId.get(i.dishId);
    if (!d || d.restaurantId !== restaurant.restaurantId) {
      violations.push({ code: 'DISH_UNAVAILABLE', message: `"${i.name}" is no longer available`, dishId: i.dishId });
      return { dishId: i.dishId, name: i.name, unitPrice: i.unitPrice, quantity: i.quantity, prep: 15 };
    }
    if (d.inStock === false) violations.push({ code: 'OUT_OF_STOCK', message: `"${d.name}" is out of stock`, dishId: d.dishId });
    const s = evaluateDishSafety(user, d as any);
    if (s.verdict === 'blocked') {
      const allergen = s.reasons.some((r) => /contain|allergen|mentions/i.test(r));
      violations.push({ code: allergen ? 'ALLERGEN_VIOLATION' : 'DIET_VIOLATION', message: s.reasons.join('; '), dishId: d.dishId });
    } else if (s.verdict === 'unverified') {
      unverified.push({ dishId: d.dishId, name: d.name, allergens: s.unverifiedAllergens });
    }
    // Server-side price from the DB, never the client's
    return { dishId: d.dishId, name: d.name, unitPrice: d.price, quantity: i.quantity, prep: d.prepTimeMinutes ?? 15 };
  });
  const loc = resolveLocation(user, restaurant.city);
  const dist = distanceKm(restaurant as any, loc);
  const priced = priceLines(lines.map(({ prep: _p, ...l }) => l));
  const pricing = computePricing(priced, dist.km);
  const eta = etaMinutes(Math.max(...lines.map((l) => l.prep)), dist.km);
  return { restaurant, priced, pricing, eta, dist, violations, unverified, loc };
}

function addressSnapshot(user: LeanUser) {
  const a = defaultAddress(user);
  if (!a) return { city: user.city };
  const x = a as any;
  const line1 = [x.house, x.building, x.street].filter(Boolean).join(', ') || x.line1 || '';
  return { label: x.label, type: x.type, line1, landmark: x.landmark ?? '', locality: x.locality, city: x.city, state: x.state ?? '', pincode: x.pincode, instructions: x.instructions ?? '' };
}

// ---------------------------------------------------------------------------
// preview_order
// ---------------------------------------------------------------------------
export interface PreviewInput {
  budget?: number;
  maxEtaMinutes?: number;
  /** allergies stated in the conversation ("no peanuts"): enforced exactly like profile allergies, incl. unverified data */
  excludeAllergens?: string[];
}

/** The profile plus allergies stated for this order (normalised, e.g. "cashew" → tree_nuts). */
function withOrderAllergens(user: LeanUser, extra?: string[] | null): LeanUser {
  if (!extra?.length) return user;
  return { ...user, allergens: [...new Set([...(user.allergens ?? []), ...normalizeAllergenList(extra)])] };
}

export async function previewOrder(userId: string, input: PreviewInput = {}) {
  const [user0, cart] = await Promise.all([loadUser(userId), getOrCreateCart(userId)]);
  const user = withOrderAllergens(user0, input.excludeAllergens);
  const v = await validateCart(user, cart);
  const budget = input.budget ?? user.defaultBudget ?? null;
  if (budget !== null && v.pricing.total > budget) {
    v.violations.push({ code: 'BUDGET_EXCEEDED', message: `Total ₹${v.pricing.total} exceeds budget ₹${budget} (includes taxes & fees)` });
  }
  if (input.maxEtaMinutes !== undefined && v.eta > input.maxEtaMinutes) {
    v.violations.push({ code: 'ETA_EXCEEDED', message: `Estimated delivery ${v.eta} min exceeds requested ${input.maxEtaMinutes} min` });
  }
  const requiresHighValueConfirmation = v.pricing.total > env.HIGH_VALUE_THRESHOLD;
  const requiresAllergenAcknowledgement = v.unverified.length > 0;
  const base = {
    restaurant: { restaurantId: v.restaurant.restaurantId, name: v.restaurant.name, city: v.restaurant.city, locality: v.restaurant.locality },
    items: v.priced,
    pricing: v.pricing,
    etaMinutes: v.eta,
    distanceKm: Math.round(v.dist.km * 10) / 10,
    distanceMethod: v.dist.method,
    budget,
    withinBudget: budget === null ? true : v.pricing.total <= budget,
    cartVersion: cart.version,
    violations: v.violations,
    requiresHighValueConfirmation,
    highValueThreshold: env.HIGH_VALUE_THRESHOLD,
    requiresAllergenAcknowledgement,
    unverifiedAllergenDishes: v.unverified,
    orderAllergens: normalizeAllergenList(input.excludeAllergens ?? []),
  };
  if (v.violations.length) {
    return { ok: false as const, confirmationId: null, expiresAt: null, ...base, deliveryAddress: addressSnapshot(user), nextStep: 'Fix the violations (change items, budget or restaurant) and call preview_order again.' };
  }
  const confirmationId = newId('cnf', 12);
  const expiresAt = new Date(Date.now() + env.CONFIRMATION_TTL_SECONDS * 1000);
  await OrderConfirmation.create({
    confirmationId,
    userId: user._id,
    restaurantId: v.restaurant.restaurantId,
    cartVersion: cart.version,
    cartHash: cartHash(cart),
    items: v.priced,
    pricing: v.pricing,
    etaMinutes: v.eta,
    distanceKm: v.dist.km,
    budget,
    requiresHighValueConfirmation,
    requiresAllergenAcknowledgement,
    orderAllergens: normalizeAllergenList(input.excludeAllergens ?? []),
    unverifiedAllergenDishes: v.unverified,
    deliveryAddress: addressSnapshot(user),
    expiresAt,
  });
  const steps = ['Show this preview to the user and ask for explicit confirmation.'];
  if (requiresHighValueConfirmation) steps.push(`Total exceeds ₹${env.HIGH_VALUE_THRESHOLD}: obtain a separate explicit high-value confirmation and pass highValueConfirmed=true.`);
  if (requiresAllergenAcknowledgement) steps.push('Allergen data is unverified for some dishes: the user must explicitly acknowledge this; then pass acknowledgeUnverifiedAllergens=true.');
  steps.push('Then call place_order with this confirmationId.');
  return { ok: true as const, confirmationId, expiresAt: expiresAt.toISOString(), ...base, deliveryAddress: addressSnapshot(user), nextStep: steps.join(' ') };
}

// ---------------------------------------------------------------------------
// place_order
// ---------------------------------------------------------------------------
export interface PlaceInput {
  confirmationId: string;
  highValueConfirmed?: boolean;
  acknowledgeUnverifiedAllergens?: boolean;
  /** default Cash on Delivery; online methods are simulated in demo mode only */
  paymentMethod?: PaymentMethod;
}

function buildSchedule(placedAt: Date, prep: number, eta: number) {
  const s = env.ORDER_SIM_SPEEDUP;
  const at = (min: number) => new Date(placedAt.getTime() + (min * 60_000) / s);
  return {
    PLACED: placedAt,
    ACCEPTED: at(1),
    PREPARING: at(2),
    OUT_FOR_DELIVERY: at(Math.max(3, prep)),
    DELIVERED: at(Math.max(4, eta)),
    speedup: s,
  };
}

async function invalidate(confirmationId: string, reason: string) {
  await OrderConfirmation.updateOne({ confirmationId, status: 'pending' }, { $set: { status: 'invalidated', invalidReason: reason } });
}

export async function placeOrder(userId: string, input: PlaceInput, channel: 'mcp' | 'genie' | 'rest' = 'rest') {
  const payment = initialPayment(input.paymentMethod); // validates the method before anything is consumed
  const conf = await OrderConfirmation.findOne({ confirmationId: input.confirmationId }).lean();
  // Do not reveal whether another user's confirmation exists.
  if (!conf || String(conf.userId) !== String(userId)) throw new AppError('CONFIRMATION_NOT_FOUND', 'Unknown confirmation ID for this user. Call preview_order first.', 404);
  if (conf.status === 'used') throw Errors.conflict('CONFIRMATION_ALREADY_USED', `This confirmation was already used for order ${conf.orderId}.`, { orderId: conf.orderId });
  if (conf.status === 'invalidated') throw Errors.conflict('CONFIRMATION_INVALID', `This confirmation is no longer valid (${conf.invalidReason}). Call preview_order again.`);
  if (conf.status === 'expired' || conf.expiresAt.getTime() <= Date.now()) {
    await OrderConfirmation.updateOne({ confirmationId: conf.confirmationId, status: 'pending' }, { $set: { status: 'expired' } });
    throw new AppError('CONFIRMATION_EXPIRED', 'This confirmation has expired. Call preview_order again.', 410);
  }
  if (conf.requiresHighValueConfirmation && input.highValueConfirmed !== true) {
    throw Errors.unprocessable('HIGH_VALUE_CONFIRMATION_REQUIRED', `Order total ₹${(conf.pricing as Pricing).total} exceeds ₹${env.HIGH_VALUE_THRESHOLD}. Ask the user for explicit additional confirmation and pass highValueConfirmed=true.`);
  }
  if (conf.requiresAllergenAcknowledgement && input.acknowledgeUnverifiedAllergens !== true) {
    throw Errors.unprocessable('ALLERGEN_ACKNOWLEDGEMENT_REQUIRED', 'Allergen information for some items is unverified. The user must explicitly acknowledge this; pass acknowledgeUnverifiedAllergens=true.', {
      unverifiedAllergenDishes: conf.unverifiedAllergenDishes,
    });
  }

  const session = await mongoose.startSession();
  let createdOrderId: string | null = null;
  let failure: AppError | null = null;
  try {
    await session.withTransaction(async () => {
      failure = null;
      // 1) Atomically claim the confirmation (single use).
      const claimed = await OrderConfirmation.findOneAndUpdate(
        { confirmationId: conf.confirmationId, userId: conf.userId, status: 'pending', expiresAt: { $gt: new Date() } },
        { $set: { status: 'used', usedAt: new Date() } },
        { returnDocument: 'after', session },
      );
      if (!claimed) {
        failure = Errors.conflict('CONFIRMATION_ALREADY_USED', 'This confirmation was already used or expired.');
        throw failure;
      }
      // 2) Cart must be exactly what was previewed.
      const cart = await Cart.findOne({ userId }).session(session);
      if (!cart || cart.version !== conf.cartVersion || cartHash(cart) !== conf.cartHash) {
        failure = Errors.conflict('CART_MODIFIED', 'The cart changed after the preview. Call preview_order again.');
        throw failure;
      }
      // 3) Re-validate everything against fresh data and the CURRENT profile.
      const user = withOrderAllergens(await loadUser(userId), (conf as any).orderAllergens); // same allergies as the preview
      const v = await validateCart(user, cart);
      if (v.violations.length) {
        failure = Errors.unprocessable(v.violations[0].code, `Order failed re-validation: ${v.violations.map((x) => x.message).join('; ')}`, { violations: v.violations });
        throw failure;
      }
      const confPricing = conf.pricing as Pricing;
      if (Math.abs(v.pricing.total - confPricing.total) > 0.009) {
        failure = Errors.conflict('PRICE_CHANGED', `Prices changed since preview (₹${confPricing.total} → ₹${v.pricing.total}). Call preview_order again.`);
        throw failure;
      }
      if (conf.budget !== null && conf.budget !== undefined && v.pricing.total > conf.budget) {
        failure = Errors.unprocessable('BUDGET_EXCEEDED', 'Order exceeds budget');
        throw failure;
      }
      const newUnverified = v.unverified.length > 0 && !conf.requiresAllergenAcknowledgement;
      if (newUnverified) {
        failure = Errors.conflict('PROFILE_CHANGED', 'Your allergen profile changed since the preview. Call preview_order again.');
        throw failure;
      }
      // 4) Create order + clear cart in the same transaction.
      const placedAt = new Date();
      const prep = Math.max(...(await Dish.find({ dishId: { $in: v.priced.map((p) => p.dishId) } }).session(session).lean()).map((d) => d.prepTimeMinutes ?? 15));
      const orderId = newId('ord', 9);
      await Order.create(
        [
          {
            orderId,
            userId,
            confirmationId: conf.confirmationId,
            restaurantId: v.restaurant.restaurantId,
            restaurantName: v.restaurant.name,
            city: v.restaurant.city,
            items: v.priced,
            pricing: v.pricing,
            etaMinutes: v.eta,
            distanceKm: v.dist.km,
            deliveryAddress: conf.deliveryAddress,
            status: 'PLACED',
            statusHistory: [{ status: 'PLACED', at: placedAt }],
            schedule: buildSchedule(placedAt, prep, v.eta),
            placedVia: channel,
            payment,
          },
        ],
        { session },
      );
      claimed.orderId = orderId;
      await claimed.save({ session });
      cart.items.splice(0, cart.items.length);
      cart.restaurantId = null;
      cart.version += 1;
      await cart.save({ session });
      createdOrderId = orderId;
    });
  } catch (e) {
    if (!failure) throw e;
  } finally {
    await session.endSession();
  }
  if (failure) {
    const f = failure as AppError;
    if (f.code !== 'CONFIRMATION_ALREADY_USED') await invalidate(conf.confirmationId, f.code);
    throw f;
  }
  logger.info({ orderId: createdOrderId, channel }, 'order placed');
  // COD orders are ready for the kitchen now; prepaid orders join the queue after payment succeeds.
  if (!awaitingPayment({ payment })) await enqueueForKitchen(createdOrderId!);
  const view = await trackOrder(userId, createdOrderId!);
  orderEvents.emit('order', { userId: String(userId), order: view });
  return view;
}

// ---------------------------------------------------------------------------
// Lifecycle simulator, tracking, cancellation
// ---------------------------------------------------------------------------
export function targetStatus(order: { status: string; schedule: any; payment?: any }, now = new Date()): OrderStatus {
  if (order.status === 'CANCELLED') return 'CANCELLED';
  // prepaid orders wait for payment before the restaurant accepts them
  if (awaitingPayment(order)) return order.status as OrderStatus;
  // queued orders wait until the kitchen worker accepts them (strict FIFO)
  const q = (order as any).queue;
  if (q && q.state !== 'accepted' && order.status === 'PLACED') return 'PLACED';
  let target: OrderStatus = 'PLACED';
  for (const st of ORDER_FLOW) {
    if (order.schedule?.[st] && new Date(order.schedule[st]).getTime() <= now.getTime()) target = st;
  }
  // never move backwards
  return ORDER_FLOW.indexOf(target as any) >= ORDER_FLOW.indexOf(order.status as any) ? target : (order.status as OrderStatus);
}

export async function advanceOrder(order: any, now = new Date()): Promise<any> {
  const target = targetStatus(order, now);
  if (target === order.status) return order;
  const from = ORDER_FLOW.indexOf(order.status);
  const to = ORDER_FLOW.indexOf(target as any);
  const steps = ORDER_FLOW.slice(from + 1, to + 1).map((s) => ({ status: s, at: new Date(order.schedule[s]) }));
  const res = await Order.findOneAndUpdate(
    { orderId: order.orderId, status: order.status },
    { $set: { status: target }, $push: { statusHistory: { $each: steps } } },
    { returnDocument: 'after' },
  ).lean();
  if (res) orderEvents.emit('order', { userId: String(res.userId), order: orderView(res) });
  return res ?? (await Order.findOne({ orderId: order.orderId }).lean());
}

export function orderView(o: any) {
  const now = Date.now();
  const deliverAt = o.schedule?.DELIVERED ? new Date(o.schedule.DELIVERED).getTime() : null;
  return {
    orderId: o.orderId as string,
    status: o.status as OrderStatus,
    restaurant: { restaurantId: o.restaurantId, name: o.restaurantName, city: o.city },
    items: o.items,
    pricing: o.pricing as Pricing,
    etaMinutes: o.etaMinutes as number,
    distanceKm: Math.round((o.distanceKm ?? 0) * 10) / 10,
    deliveryAddress: o.deliveryAddress,
    statusHistory: (o.statusHistory ?? []).map((h: any) => ({ status: h.status, at: new Date(h.at).toISOString() })),
    expectedDeliveryAt: deliverAt ? new Date(deliverAt).toISOString() : null,
    simulatedMinutesRemaining:
      deliverAt && o.status !== 'DELIVERED' && o.status !== 'CANCELLED' ? Math.max(0, Math.round(((deliverAt - now) * (o.schedule?.speedup ?? 1)) / 60000)) : 0,
    cancellable: CANCELLABLE.includes(o.status),
    cancelledReason: o.cancelledReason ?? null,
    placedVia: o.placedVia,
    kitchenQueue: o.queue ? { state: o.queue.state as string, position: o.queue.state === 'queued' || o.queue.state === 'processing' ? kitchenQueueState(o.orderId).position ?? null : null } : null,
    payment: o.payment
      ? { method: o.payment.method, status: o.payment.status, mode: o.payment.mode, reference: o.payment.reference ?? null, paidAt: o.payment.paidAt ? new Date(o.payment.paidAt).toISOString() : null, note: o.payment.note ?? null }
      : { method: 'cod', status: 'cod_due', mode: 'cod', reference: null, paidAt: null, note: null },
    createdAt: o.createdAt ? new Date(o.createdAt).toISOString() : null,
  };
}
export type OrderView = ReturnType<typeof orderView>;

export async function trackOrder(userId: string, orderId: string) {
  const o = await Order.findOne({ orderId, userId }).lean();
  if (!o) throw Errors.notFound('Order');
  return orderView(await advanceOrder(o));
}

export async function cancelOrder(userId: string, orderId: string, reason?: string) {
  const o = await Order.findOne({ orderId, userId }).lean();
  if (!o) throw Errors.notFound('Order');
  const cur = await advanceOrder(o);
  if (!CANCELLABLE.includes(cur.status)) {
    throw Errors.conflict('CANCELLATION_NOT_ALLOWED', `Order is ${cur.status}; cancellation is only allowed while PLACED or ACCEPTED.`, { status: cur.status });
  }
  const res = await Order.findOneAndUpdate(
    { orderId, userId, status: { $in: CANCELLABLE } },
    { $set: { status: 'CANCELLED', cancelledReason: reason?.slice(0, 200) || 'Cancelled by customer', payment: paymentAfterCancel(cur.payment) }, $push: { statusHistory: { status: 'CANCELLED', at: new Date() } } },
    { returnDocument: 'after' },
  ).lean();
  if (!res) throw Errors.conflict('CANCELLATION_NOT_ALLOWED', 'Order progressed and can no longer be cancelled.');
  const view = orderView(res);
  orderEvents.emit('order', { userId: String(userId), order: view });
  return view;
}

export async function listOrders(userId: string, limit = 20) {
  const orders = await Order.find({ userId }).sort({ createdAt: -1 }).limit(Math.min(limit, 100)).lean();
  const out = [];
  for (const o of orders) out.push(orderView(await advanceOrder(o)));
  return out;
}

/**
 * G2 preference memory: the user's "usual" = the restaurant + basket they have ordered most often
 * (ties → most recent), from their own non-cancelled orders only.
 */
/**
 * G2 preference memory: the most frequent past basket (optionally at a named restaurant), from real orders
 * placed after the user last cleared their memory. Never affects allergy/diet rules (those live in the profile).
 */
export async function usualOrder(userId: string, restaurantName?: string) {
  const user = await User.findById(userId).select('memoryClearedAt').lean();
  const q: Record<string, unknown> = { userId, status: { $ne: 'CANCELLED' } };
  if ((user as any)?.memoryClearedAt) q.createdAt = { $gt: (user as any).memoryClearedAt };
  if (restaurantName) q.restaurantName = { $regex: restaurantName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'s\b|s\b/g, ''), $options: 'i' };
  const orders = await Order.find(q).sort({ createdAt: -1 }).limit(50).lean();
  if (!orders.length) return null;
  const groups = new Map<string, { o: any; n: number }>();
  for (const o of orders) {
    const items = (o.items as any[]).map((i) => ({ dishId: i.dishId, name: i.name, quantity: i.quantity }));
    const key = `${o.restaurantId}|${items.map((i) => `${i.dishId}x${i.quantity}`).sort().join(',')}`;
    const g = groups.get(key);
    if (g) g.n++;
    else groups.set(key, { o: { ...o, items }, n: 1 }); // first seen = most recent
  }
  const best = [...groups.values()].sort((a, b) => b.n - a.n)[0];
  return {
    restaurantId: best.o.restaurantId as string,
    restaurantName: best.o.restaurantName as string,
    items: best.o.items as Array<{ dishId: string; name: string; quantity: number }>,
    timesOrdered: best.n,
    lastOrderedAt: best.o.createdAt as Date,
  };
}

let timer: NodeJS.Timeout | null = null;
export function startOrderSimulator() {
  if (!env.ORDER_SIM_ENABLED || timer) return;
  timer = setInterval(async () => {
    try {
      const active = await Order.find({ status: { $nin: ['DELIVERED', 'CANCELLED'] } }).limit(500).lean();
      for (const o of active) await advanceOrder(o);
      await expireUnpaidOrders();
    } catch (e) {
      logger.warn({ err: e }, 'order simulator tick failed');
    }
  }, env.ORDER_SIM_TICK_MS);
  timer.unref();
}
export function stopOrderSimulator() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Prepaid orders not paid within PAYMENT_TIMEOUT_MINUTES are cancelled (nothing was charged). */
export async function expireUnpaidOrders(now = new Date()) {
  const cutoff = new Date(now.getTime() - env.PAYMENT_TIMEOUT_MINUTES * 60_000);
  const stale = await Order.find({ status: 'PLACED', 'payment.status': { $in: ['pending', 'failed'] }, createdAt: { $lt: cutoff } }).limit(200).lean();
  for (const o of stale) {
    const res = await Order.findOneAndUpdate(
      { orderId: o.orderId, status: 'PLACED', 'payment.status': { $in: ['pending', 'failed'] } },
      { $set: { status: 'CANCELLED', cancelledReason: 'Payment not completed in time', payment: paymentAfterCancel(o.payment) }, $push: { statusHistory: { status: 'CANCELLED', at: now } } },
      { returnDocument: 'after' },
    ).lean();
    if (res) orderEvents.emit('order', { userId: String(res.userId), order: orderView(res) });
  }
}

/** After a successful payment (or a switch to cash on delivery) the order joins the kitchen queue. */
export async function onPaymentSucceeded(order: any) {
  await enqueueForKitchen(order.orderId);
  const res = await Order.findOne({ orderId: order.orderId }).lean();
  const view = orderView(res);
  orderEvents.emit('order', { userId: String(res!.userId), order: view, event: 'payment' });
  return view;
}

// ---------------------------------------------------------------------------
// Kitchen FIFO queue: orders are accepted strictly one at a time, in the order they became ready.
// ---------------------------------------------------------------------------
let queueSeq = 0;
const processMs = () => env.KITCHEN_QUEUE_PROCESS_MS ?? (env.NODE_ENV === 'test' ? 0 : 1500);

async function acceptFromQueue(orderId: string) {
  const o = await Order.findOneAndUpdate({ orderId, 'queue.state': 'queued' }, { $set: { 'queue.state': 'processing' }, $inc: { 'queue.attempts': 1 } }, { returnDocument: 'after' }).lean();
  if (!o) return; // already handled (e.g. duplicate enqueue)
  const now = new Date();
  if (o.status !== 'PLACED') {
    // cancelled (or otherwise moved on) while waiting in line: skip it, never accept it
    await Order.updateOne({ orderId }, { $set: { 'queue.state': 'skipped', 'queue.processedAt': now } });
    return;
  }
  const ms = processMs();
  if (ms > 0) await new Promise((r) => setTimeout(r, ms)); // simulated handling time — only for orders actually accepted
  // The kitchen accepts now: shift the remaining planned timeline so it starts at acceptance.
  const placed = new Date((o.schedule as any)?.PLACED ?? o.createdAt).getTime();
  const plannedAccept = new Date((o.schedule as any)?.ACCEPTED ?? placed).getTime();
  const shift = now.getTime() - plannedAccept;
  const schedule: Record<string, unknown> = { ...(o.schedule as any) };
  for (const st of ORDER_FLOW) if (st !== 'PLACED' && schedule[st]) schedule[st] = new Date(new Date(schedule[st] as any).getTime() + shift);
  const res = await Order.findOneAndUpdate(
    { orderId, status: 'PLACED' },
    { $set: { status: 'ACCEPTED', schedule, 'queue.state': 'accepted', 'queue.processedAt': now }, $push: { statusHistory: { status: 'ACCEPTED', at: now } } },
    { returnDocument: 'after' },
  ).lean();
  if (!res) {
    await Order.updateOne({ orderId }, { $set: { 'queue.state': 'skipped', 'queue.processedAt': now } });
    return;
  }
  logger.info({ orderId, seq: res.queue?.seq }, 'kitchen accepted order (FIFO)');
  orderEvents.emit('order', { userId: String(res.userId), order: orderView(res) });
}

export const kitchenQueue = new SequentialProcessor<string>('kitchen queue', acceptFromQueue, {
  maxAttempts: 3,
  autoRun: () => env.KITCHEN_QUEUE_MODE === 'auto',
  onFailed: async (orderId, err) => {
    logger.error({ orderId, err: (err as Error)?.message }, 'kitchen queue: order failed after retries');
    await Order.updateOne({ orderId }, { $set: { 'queue.state': 'failed', 'queue.error': String((err as Error)?.message ?? err).slice(0, 200) } });
  },
});

/** Put a ready order at the back of the kitchen queue (idempotent). Returns its 1-based position. */
export async function enqueueForKitchen(orderId: string): Promise<number> {
  const res = await Order.updateOne(
    { orderId, status: 'PLACED', $or: [{ queue: null }, { queue: { $exists: false } }] },
    { $set: { queue: { state: 'queued', seq: ++queueSeq + Date.now() * 1000, enqueuedAt: new Date(), attempts: 0 } } },
  );
  if (!res.modifiedCount) return 0;
  return kitchenQueue.enqueue(orderId);
}

/** After a restart: put orders that were waiting back in line, in their original order. */
export async function recoverKitchenQueue() {
  await Order.updateMany({ 'queue.state': 'processing' }, { $set: { 'queue.state': 'queued' } });
  const waiting = await Order.find({ 'queue.state': 'queued' }).sort({ 'queue.seq': 1 }).select('orderId').lean();
  for (const o of waiting) kitchenQueue.enqueue(o.orderId);
  return waiting.length;
}

/** Operator view: the waiting orders in exact FIFO order, with items and totals. */
export async function kitchenQueueSnapshot() {
  const ids = kitchenQueue.queue.toArray().map((x) => x.item);
  const docs = new Map((await Order.find({ orderId: { $in: ids } }).select('orderId restaurantName items pricing status queue createdAt').lean()).map((o) => [o.orderId, o]));
  const view = (id: string, i: number) => {
    const o: any = docs.get(id);
    return o
      ? { position: i + 1, orderId: id, restaurant: o.restaurantName, items: (o.items ?? []).map((x: any) => ({ name: x.name, quantity: x.quantity, lineTotal: x.lineTotal })), itemCount: (o.items ?? []).reduce((n: number, x: any) => n + (x.quantity ?? 0), 0), total: o.pricing?.total ?? null, status: o.status, enqueuedAt: o.queue?.enqueuedAt ?? null }
      : { position: i + 1, orderId: id, restaurant: null, items: [], itemCount: 0, total: null, status: 'unknown', enqueuedAt: null };
  };
  const waiting = ids.map(view);
  return { mode: env.KITCHEN_QUEUE_MODE, size: waiting.length, processing: kitchenQueue.current, next: waiting[0] ?? null, waiting, processed: kitchenQueue.processed, failed: kitchenQueue.failed };
}

/** Manual mode (or an operator override): accept the next waiting order. 409 when the queue is empty. */
export async function dequeueNextOrder() {
  let id: string;
  try {
    id = await kitchenQueue.processNext();
  } catch (e) {
    if ((e as Error).name === 'EmptyQueueError') throw new AppError('QUEUE_EMPTY', 'The order queue is empty — nothing to process.', 409);
    if (/already processing/.test((e as Error).message)) throw new AppError('QUEUE_BUSY', 'The queue worker is processing an order right now. Try again in a moment.', 409);
    throw e;
  }
  const o = await Order.findOne({ orderId: id }).lean();
  return orderView(o);
}

export function kitchenQueueState(orderId?: string) {
  const ids = kitchenQueue.queue.toArray().map((x) => x.item);
  return {
    waiting: ids.length,
    processing: kitchenQueue.current,
    processed: kitchenQueue.processed,
    failed: kitchenQueue.failed,
    position: orderId ? (kitchenQueue.current === orderId ? 0 : ids.indexOf(orderId) + 1 || null) : undefined,
  };
}
