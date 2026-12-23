import { z } from 'zod';
import { Cart } from '../models/Cart.js';
import { Dish } from '../models/Dish.js';
import { Restaurant } from '../models/Restaurant.js';
import { evaluateDishSafety } from '../domain/guardrails.js';
import { distanceKm, etaMinutes } from '../domain/eta.js';
import { computePricing, priceLines } from '../domain/pricing.js';
import { AppError, Errors } from '../utils/errors.js';
import { sha256 } from '../utils/ids.js';
import { deliverabilityProblem, loadUser, resolveLocation, servedRestaurant, type LeanUser } from './catalogService.js';
import { isOpenNow } from '../domain/hours.js';

export interface AddToCartInput {
  dishId: string;
  quantity: number;
  mode?: 'increment' | 'set';
  replaceCart?: boolean;
}

export function safetyError(reasons: string[], dishName: string): AppError {
  const allergen = reasons.some((r) => /contain|allergen|mentions/i.test(r));
  return Errors.unprocessable(allergen ? 'ALLERGEN_VIOLATION' : 'DIET_VIOLATION', `"${dishName}" cannot be ordered for this user: ${reasons.join('; ')}`, { reasons });
}

export async function getOrCreateCart(userId: string) {
  return Cart.findOneAndUpdate({ userId }, { $setOnInsert: { userId, items: [], version: 0 } }, { upsert: true, returnDocument: 'after' });
}

export function cartHash(cart: { restaurantId?: string | null; items: Array<{ dishId: string; quantity: number; unitPrice: number }> }): string {
  const items = [...cart.items].map((i) => `${i.dishId}:${i.quantity}:${i.unitPrice}`).sort();
  return sha256(`${cart.restaurantId ?? ''}|${items.join(',')}`);
}

export async function addToCart(userId: string, input: AddToCartInput, addedBy: { userId: string; name: string } | null = null) {
  // independent reads in parallel (fewer sequential round trips to a remote database)
  const [user, dish, cartDoc] = await Promise.all([loadUser(userId), Dish.findOne({ dishId: input.dishId }).lean(), getOrCreateCart(userId)]);
  if (!dish) throw Errors.notFound('Dish');
  const restaurant = await Restaurant.findOne({ restaurantId: dish.restaurantId }).lean();
  if (!servedRestaurant(restaurant)) throw Errors.notFound('Restaurant');
  const mode = input.mode ?? 'increment';
  const removing = mode === 'set' && input.quantity === 0;

  if (!removing) {
    if (!isOpenNow(restaurant)) throw Errors.unprocessable('RESTAURANT_CLOSED', `${restaurant.name} is closed and cannot accept orders right now`);
    const outside = deliverabilityProblem(user, restaurant as any);
    if (outside) throw Errors.unprocessable('OUTSIDE_DELIVERY_AREA', outside);
    if (dish.inStock === false) throw Errors.unprocessable('OUT_OF_STOCK', `"${dish.name}" is out of stock`);
    const safety = evaluateDishSafety(user, dish as any);
    if (safety.verdict === 'blocked') throw safetyError(safety.reasons, dish.name);
  }

  const cart = cartDoc;
  if (cart.items.length && cart.restaurantId && cart.restaurantId !== dish.restaurantId) {
    if (removing) throw Errors.notFound('Cart item');
    if (!input.replaceCart) {
      throw Errors.conflict('CART_RESTAURANT_CONFLICT', 'Your cart has items from another restaurant. Pass replaceCart=true to start a new cart.', {
        currentRestaurantId: cart.restaurantId,
      });
    }
    cart.items.splice(0, cart.items.length);
  } else if (input.replaceCart && !removing) {
    cart.items.splice(0, cart.items.length);
  }

  const idx = cart.items.findIndex((i) => i.dishId === dish.dishId);
  const current = idx >= 0 ? cart.items[idx].quantity : 0;
  const next = mode === 'set' ? input.quantity : current + input.quantity;
  if (next > 20) throw Errors.validation('Maximum quantity per item is 20');
  if (next <= 0) {
    if (idx < 0) throw Errors.notFound('Cart item');
    cart.items.splice(idx, 1);
  } else if (idx >= 0) {
    cart.items[idx].quantity = next;
    cart.items[idx].unitPrice = dish.price;
  } else {
    cart.items.push({ dishId: dish.dishId, name: dish.name, unitPrice: dish.price, quantity: next, addedBy } as any);
  }
  cart.restaurantId = cart.items.length ? dish.restaurantId : null;
  cart.version = (cart.version ?? 0) + 1;
  await cart.save();
  return viewCart(userId, user);
}

export async function clearCart(userId: string) {
  await Cart.updateOne({ userId }, { $set: { items: [], restaurantId: null }, $inc: { version: 1 } }, { upsert: true });
  return viewCart(userId);
}

/** Cart with live DB prices, safety re-evaluation and an estimated bill. */
export async function viewCart(userId: string, preloadedUser?: LeanUser) {
  const user = preloadedUser ?? (await loadUser(userId));
  const cart = await getOrCreateCart(userId);
  const items = cart.items ?? [];
  if (!items.length) {
    return { cartVersion: cart.version, restaurant: null, items: [], itemCount: 0, pricing: computePricing([], 0), etaMinutes: null, warnings: [] as string[] };
  }
  const restaurant = await Restaurant.findOne({ restaurantId: cart.restaurantId }).lean();
  const dishes = await Dish.find({ dishId: { $in: items.map((i) => i.dishId) } }).lean();
  const byId = new Map(dishes.map((d) => [d.dishId, d]));
  const warnings: string[] = [];
  let loc = null;
  try {
    loc = resolveLocation(user, restaurant?.city);
  } catch {
    loc = null;
  }
  const dist = restaurant ? distanceKm(restaurant as any, loc) : { km: 0, method: 'estimated' as const };
  if (restaurant && !isOpenNow(restaurant)) warnings.push(`${restaurant.name} is currently closed.`);
  const lines = items.map((i) => {
    const d = byId.get(i.dishId);
    if (!d) warnings.push(`"${i.name}" is no longer on the menu.`);
    else {
      if (d.inStock === false) warnings.push(`"${d.name}" is out of stock.`);
      if (d.price !== i.unitPrice) warnings.push(`Price of "${d.name}" changed from ₹${i.unitPrice} to ₹${d.price}.`);
    }
    const safety = d ? evaluateDishSafety(user, d as any) : null;
    if (safety?.verdict === 'blocked') warnings.push(`"${i.name}" is not allowed for your profile: ${safety.reasons.join('; ')}`);
    return {
      dishId: i.dishId,
      name: i.name,
      unitPrice: d?.price ?? i.unitPrice,
      quantity: i.quantity,
      addedBy: (i as any).addedBy?.name ?? null,
      spiceLevel: d?.spiceLevel ?? null,
      diet: d?.diet ?? null,
      cuisines: d?.cuisines ?? [],
      category: d?.category ?? '',
      safety: safety ? { verdict: safety.verdict, unverifiedAllergens: safety.unverifiedAllergens, reasons: safety.reasons } : null,
    };
  });
  const priced = priceLines(lines);
  const prep = Math.max(...lines.map((l) => byId.get(l.dishId)?.prepTimeMinutes ?? 15));
  return {
    cartVersion: cart.version,
    groupShare: cart.shareToken && cart.shareExpiresAt && cart.shareExpiresAt > new Date() ? { token: cart.shareToken, expiresAt: cart.shareExpiresAt } : null,
    restaurant: restaurant
      ? { restaurantId: restaurant.restaurantId, name: restaurant.name, city: restaurant.city, locality: restaurant.locality, isOpen: isOpenNow(restaurant) }
      : null,
    items: lines.map((l, i) => ({ ...l, lineTotal: priced[i].lineTotal })),
    itemCount: lines.reduce((s, l) => s + l.quantity, 0),
    pricing: computePricing(priced, dist.km),
    etaMinutes: etaMinutes(prep, dist.km),
    distanceKm: Math.round(dist.km * 10) / 10,
    distanceMethod: dist.method,
    warnings,
  };
}
export type CartView = Awaited<ReturnType<typeof viewCart>>;

export const UpdateCartSchema = z.object({
  action: z.enum(['set', 'increment', 'decrement', 'remove', 'clear']).describe('set = exact quantity; remove = drop the item; clear = empty the cart'),
  dishId: z.string().min(3).max(40).optional().describe('Item to change (from view_cart). Either dishId or itemName is needed unless action is clear.'),
  itemName: z.string().min(2).max(80).optional().describe('Words from the cart item name, e.g. "juice" — must match exactly one cart line'),
  quantity: z.number().int().min(0).max(20).optional().describe('For set (exact), increment/decrement (by how many; default 1)'),
});
export type UpdateCartInput = z.infer<typeof UpdateCartSchema>;

/** Change or remove a line already in the cart. Names are resolved only against the user's own cart lines. */
export async function updateCart(userId: string, input: UpdateCartInput) {
  if (input.action === 'clear') return clearCart(userId);
  const cart = await getOrCreateCart(userId);
  const lines = (cart.items ?? []) as Array<{ dishId: string; name: string; quantity: number }>;
  if (!lines.length) throw Errors.unprocessable('CART_EMPTY', 'Your cart is empty.');
  let line = input.dishId ? lines.find((l) => l.dishId === input.dishId) : undefined;
  if (!line && input.itemName) {
    const words = input.itemName.toLowerCase().split(/\s+/).filter((w) => w.length >= 2).map((w) => w.replace(/(es|s)$/, ''));
    const hits = lines.filter((l) => words.every((w) => l.name.toLowerCase().includes(w)));
    if (hits.length > 1) throw Errors.conflict('AMBIGUOUS_CART_ITEM', `"${input.itemName}" matches ${hits.map((h) => h.name).join(', ')}. Which one?`, { matches: hits.map((h) => ({ dishId: h.dishId, name: h.name })) });
    line = hits[0];
  }
  if (!line) throw Errors.notFound('Cart item');
  const by = input.quantity ?? 1;
  const next = input.action === 'remove' ? 0 : input.action === 'set' ? (input.quantity ?? line.quantity) : input.action === 'increment' ? line.quantity + by : line.quantity - by;
  return addToCart(userId, { dishId: line.dishId, quantity: Math.max(0, next), mode: 'set', replaceCart: false });
}
