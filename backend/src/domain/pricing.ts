import { env } from '../config/env.js';
import { round2 } from '../utils/ids.js';

/**
 * All prices are computed server-side from the database. Client-supplied totals are never used.
 *
 *  subtotal      = Σ unitPrice(DB) × qty
 *  gst           = subtotal × GST_RATE (5% on food, rounded to paise)
 *  deliveryFee   = DELIVERY_FEE_BASE + max(0, km − DELIVERY_FEE_FREE_KM) × DELIVERY_FEE_PER_KM  (rounded to ₹)
 *  platformFee   = PLATFORM_FEE
 *  packagingFee  = PACKAGING_FEE
 *  total         = subtotal + gst + deliveryFee + platformFee + packagingFee
 */
export interface PricedLine {
  dishId: string;
  name: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
}
export interface Pricing {
  currency: 'INR';
  subtotal: number;
  gst: number;
  deliveryFee: number;
  platformFee: number;
  packagingFee: number;
  total: number;
}

export function deliveryFee(km: number): number {
  return Math.round(env.DELIVERY_FEE_BASE + Math.max(0, km - env.DELIVERY_FEE_FREE_KM) * env.DELIVERY_FEE_PER_KM);
}

export function priceLines(lines: Array<{ dishId: string; name: string; unitPrice: number; quantity: number }>): PricedLine[] {
  return lines.map((l) => ({ ...l, lineTotal: round2(l.unitPrice * l.quantity) }));
}

export function computePricing(lines: PricedLine[], km: number): Pricing {
  const subtotal = round2(lines.reduce((s, l) => s + l.lineTotal, 0));
  const gst = round2(subtotal * env.GST_RATE);
  const dFee = lines.length ? deliveryFee(km) : 0;
  const platformFee = lines.length ? env.PLATFORM_FEE : 0;
  const packagingFee = lines.length ? env.PACKAGING_FEE : 0;
  return { currency: 'INR', subtotal, gst, deliveryFee: dFee, platformFee, packagingFee, total: round2(subtotal + gst + dFee + platformFee + packagingFee) };
}

/** Fixed charges for a given distance — used by agents to budget dishes before previewing. */
export function estimateCharges(subtotal: number, km: number): number {
  return round2(subtotal * env.GST_RATE + deliveryFee(km) + env.PLATFORM_FEE + env.PACKAGING_FEE);
}
