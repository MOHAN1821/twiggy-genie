/**
 * Group orders (bonus): the cart owner shares a link; signed-in friends add dishes from the SAME restaurant
 * into the owner's cart. Only the owner can preview and place the order, so the confirmation-id flow,
 * budget checks and all guardrails stay exactly as for a normal order.
 *
 * Safety: a friend's dish must be allowed for the OWNER's profile (owner's order, enforced again at
 * preview/place) AND for the FRIEND's own diet/allergens (the friend eats it).
 */
import crypto from 'node:crypto';
import { Cart } from '../models/Cart.js';
import { Dish } from '../models/Dish.js';
import { Restaurant } from '../models/Restaurant.js';
import { User } from '../models/User.js';
import { evaluateDishSafety } from '../domain/guardrails.js';
import { Errors } from '../utils/errors.js';
import { addToCart, getOrCreateCart, safetyError, viewCart } from './cartService.js';
import { getMenu, loadUser, restaurantView } from './catalogService.js';

const TTL_HOURS = 24;

export async function createShare(ownerId: string) {
  const cart = await getOrCreateCart(ownerId);
  if (!cart.restaurantId || !cart.items.length) throw Errors.unprocessable('CART_EMPTY', 'Add at least one dish first, so friends know which restaurant to order from.');
  if (!cart.shareToken || !cart.shareExpiresAt || cart.shareExpiresAt < new Date()) {
    cart.shareToken = crypto.randomBytes(18).toString('base64url');
  }
  cart.shareExpiresAt = new Date(Date.now() + TTL_HOURS * 3600_000);
  await cart.save();
  return { token: cart.shareToken, path: `/group/${cart.shareToken}`, expiresAt: cart.shareExpiresAt };
}

export async function revokeShare(ownerId: string) {
  await Cart.updateOne({ userId: ownerId }, { $set: { shareToken: null, shareExpiresAt: null } });
  return { ok: true };
}

async function cartByToken(token: string) {
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) throw Errors.notFound('Group order');
  const cart = await Cart.findOne({ shareToken: token });
  if (!cart || !cart.shareExpiresAt || cart.shareExpiresAt < new Date() || !cart.restaurantId) throw Errors.notFound('Group order');
  return cart;
}

const firstName = (n?: string | null) => (n ?? '').trim().split(/\s+/)[0] || 'Your friend';

export async function getGroup(token: string, friendId: string, query?: string) {
  const cart = await cartByToken(token);
  const ownerId = String(cart.userId);
  const owner = await loadUser(ownerId);
  const friend = await loadUser(friendId);
  const restaurant = await Restaurant.findOne({ restaurantId: cart.restaurantId }).lean();
  if (!restaurant) throw Errors.notFound('Restaurant');
  // Menu filtered by the OWNER's profile; each dish also marked for the friend's own profile.
  const menu = await getMenu(owner, { restaurantId: cart.restaurantId!, query, limit: 80 });
  const dishes = menu.dishes.map((d: any) => {
    const mine = evaluateDishSafety(friend, d);
    return { ...d, forYou: { verdict: mine.verdict, reasons: mine.reasons } };
  });
  const view = await viewCart(ownerId, owner);
  return {
    isOwner: ownerId === friendId,
    ownerName: firstName(owner.name),
    restaurant: restaurantView(restaurant, null),
    expiresAt: cart.shareExpiresAt,
    items: view.items.map((i: any) => ({ dishId: i.dishId, name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, addedBy: i.addedBy ?? firstName(owner.name) })),
    itemCount: view.itemCount,
    subtotal: view.pricing.subtotal,
    dishes,
    note: `${firstName(owner.name)} places the order. Dishes that don't suit ${firstName(owner.name)}'s diet or allergies are hidden.`,
  };
}

export async function addToGroup(token: string, friendId: string, input: { dishId: string; quantity: number }) {
  const cart = await cartByToken(token);
  const ownerId = String(cart.userId);
  const dish = await Dish.findOne({ dishId: input.dishId }).lean();
  if (!dish) throw Errors.notFound('Dish');
  if (dish.restaurantId !== cart.restaurantId) throw Errors.unprocessable('WRONG_RESTAURANT', 'Group orders are from one restaurant — pick a dish from this menu.');
  const friend = await User.findById(friendId).lean();
  if (!friend) throw Errors.notFound('User');
  const mine = evaluateDishSafety(friend as any, dish as any);
  if (mine.verdict === 'blocked') throw safetyError(mine.reasons, dish.name);
  // Owner's guardrails (allergen, diet, closed, deliverable) are enforced inside addToCart.
  const by = ownerId === friendId ? null : { userId: friendId, name: firstName(friend.name) };
  await addToCart(ownerId, { dishId: input.dishId, quantity: input.quantity, mode: 'increment' }, by);
  return getGroup(token, friendId);
}

/** A friend can remove only lines they added; the owner can remove anything. */
export async function removeFromGroup(token: string, friendId: string, dishId: string) {
  const cart = await cartByToken(token);
  const ownerId = String(cart.userId);
  const line = cart.items.find((i) => i.dishId === dishId);
  if (!line) throw Errors.notFound('Cart item');
  if (ownerId !== friendId && (line as any).addedBy?.userId !== friendId) throw Errors.forbidden('You can only remove dishes you added.');
  await addToCart(ownerId, { dishId, quantity: 0, mode: 'set' });
  return getGroup(token, friendId);
}
