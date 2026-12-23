/**
 * Genie's deterministic provider.
 *
 * Used (a) when no GEMINI_API_KEY is configured, and (b) by the evaluation harness so results are
 * repeatable. It is a real dialogue manager that plans tool calls through the SAME traced tool
 * runner as the LLM provider (so it is subject to the same backend guardrails and place_order gate).
 */
import { env } from '../config/env.js';
import { listOrders, usualOrder } from '../services/orderService.js';
import { viewCart } from '../services/cartService.js';
import { forgetTurnUser, loadUser, type LeanUser } from '../services/catalogService.js';
import { User } from '../models/User.js';
import { resolveSupportedPlace } from '../services/catalogService.js';
import { SUPPORTED_CITY_NAMES, supportedCity } from '../domain/supportedCities.js';
import { estimateCharges } from '../domain/pricing.js';
import { classifyCuisines, normalizeAllergen } from '../domain/classify.js';
import { parseMessage, foodVocabulary, type ItemRequest, type ParsedMessage } from './nlu.js';
import { addResults, dishCard, restaurantCard, runTool, streamText, type Provider, type TurnContext, type Usage } from './runtime.js';

interface Constraints {
  budget?: number;
  maxEta?: number;
  minSpice?: number;
  maxSpice?: number;
  allergens?: string[];
  dietRequest?: 'veg' | 'egg' | 'nonveg' | 'jain';
  city?: string;
  cheap?: boolean;
}

const SPICE_LABEL = ['not spicy', 'mild', 'medium-spicy', 'very spicy'];

const MEAT_RE = /\b(chicken|mutton|lamb|goat|beef|pork|bacon|ham|sausage|salami|pepperoni|keema|kheema|fish|prawns?|shrimps?|crab|lobster|squid|seafood|tuna|meat|non[- ]?veg)\b/i;
const EGG_RE = /\b(egg|eggs|omelet|omelette|anda|ande)\b/i;
const JAIN_RE = /\b(onion|garlic|potato|aloo|carrot|beetroot|radish|ginger)\b/i;
const DIET_NAME: Record<string, string> = { veg: 'vegetarian', jain: 'Jain', eggetarian: 'eggetarian', egg: 'eggetarian' };

/** Explain why a requested dish conflicts with the saved diet (instead of searching and failing). */
export function dietConflict(diet: string | undefined, message: string, itemText = ''): string | null {
  const d = (diet ?? 'nonveg').toLowerCase();
  if (d === 'nonveg') return null;
  // ignore negated mentions: "no egg", "without chicken", "egg free", "bina anda", "chicken vaddu"
  const text = message
    .replace(/\b(no|without|not|except|avoid|minus|bina|skip)\s+(any\s+)?\w+/gi, ' ')
    .replace(/\b\w+[- ](free|nahi|nahin|vaddu|mat)\b/gi, ' ')
    .trim();
  if (!text) return null;
  const meat = text.match(MEAT_RE)?.[1];
  const egg = text.match(EGG_RE)?.[1];
  const root = d === 'jain' ? text.match(JAIN_RE)?.[1] : undefined;
  const what = meat ? `contains ${meat.toLowerCase()} (non-vegetarian)` : egg && (d === 'veg' || d === 'jain') ? 'contains egg' : root ? `contains ${root.toLowerCase()}, which Jain food avoids` : null;
  if (!what) return null;
  const dish = (itemText && (MEAT_RE.test(itemText) || EGG_RE.test(itemText) || JAIN_RE.test(itemText)) ? itemText : text.replace(/\b(please|pls|add|order|get|me|i want|i'd like|can i have|want)\b/gi, ' ')).trim().replace(/\s+/g, ' ').slice(0, 60);
  const alt = meat || egg ? dish.replace(MEAT_RE, d === 'eggetarian' || d === 'egg' ? 'egg' : 'paneer').replace(EGG_RE, 'paneer') : dish.replace(JAIN_RE, '').trim();
  return `"${dish}" ${what}, but your profile diet is **${DIET_NAME[d] ?? d}**, so I won't add it. Want **${alt || 'a veg option'}** instead? (If your diet has changed, update it in Profile.)`;
}
const MAIN_INGREDIENTS = [
  'paneer', 'chicken', 'mutton', 'fish', 'prawn', 'egg', 'dal', 'aloo', 'gobi', 'mushroom', 'chole', 'rajma', 'biryani', 'pizza', 'burger', 'pasta',
  'noodles', 'rice', 'dosa', 'idli', 'momos', 'momo', 'roll', 'wrap', 'sandwich', 'kebab', 'tikka', 'soup', 'salad', 'thali', 'paratha', 'naan',
  'corn', 'tofu', 'soya', 'veg', 'fries', 'manchurian', 'shawarma', 'taco', 'burrito', 'cake', 'brownie', 'ice', 'shake',
];

const fmt = (n: number) => `₹${Number.isInteger(n) ? n : n.toFixed(2)}`;

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Whole-word (plural-tolerant) token hits: "butter" must not match "butterscotch". */
function tokenHits(text: string, query: string): number {
  if (!query) return 0;
  const hay = text.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => (t.length > 4 && t.endsWith('oes') ? t.slice(0, -2) : t.length > 3 && t.endsWith('s') && !t.endsWith('ss') ? t.slice(0, -1) : t)) // "pizzas" → "pizza"
    .reduce((s, t) => s + (new RegExp(`\\b${esc(t)}(?:s|es)?\\b`).test(hay) ? 1 : 0), 0);
}

/** Keep dishes matching all query words; else fall back to ones matching the head noun (last word, e.g. "naan" in "butter naan"). */
function matchQuery(cands: any[], query: string): any[] {
  const toks = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!toks.length) return cands;
  const all = cands.filter((d) => tokenHits(d.name, query) === toks.length);
  if (all.length) return all;
  const head = toks[toks.length - 1];
  // Words that define WHAT the dish is ("chicken" biryani, "paneer" tikka) are never relaxed away.
  const defining = toks.filter((t) => DEFINING.has(t));
  return cands.filter((d) => tokenHits(d.name, head) > 0 && defining.every((t) => tokenHits(d.name, t) > 0));
}
const DEFINING = new Set(['chicken', 'mutton', 'lamb', 'goat', 'fish', 'prawn', 'prawns', 'shrimp', 'crab', 'egg', 'eggs', 'paneer', 'mushroom', 'keema', 'beef', 'pork', 'soya', 'veg', 'veggie', 'vegetable', 'aloo', 'gobi', 'dal', 'rajma', 'chole', 'tofu']);

const NON_MAIN = new Set(['Beverages', 'Desserts', 'Bakery', 'Snacks & Namkeen', 'Indian Sweets']);

/** The dish IS the thing asked for when its last word matches ("Margherita Pizza" for "pizza", not "Pizza Dosa"). */
function headNounHit(name: string, query: string): boolean {
  if (!query) return false;
  const stem = (t: string) => t.toLowerCase().replace(/[^a-z]/g, '').replace(/(es|s)$/, '');
  // "Paneer Tikka (8 Pcs)" / "Chicken Biryani [Half]" / "Dal Makhani - 500 ml": the dish is what comes before those
  const core = name.replace(/\([^)]*\)|\[[^\]]*\]|\s[-–|:]\s.*$/g, ' ');
  const nw = core.split(/[^a-zA-Z]+/).filter((w) => w.length > 1 && !/^(veg|nonveg|medium|large|small|regular|half|full|pcs|pc|pieces|piece|plate|portion|serves|ml|gm|gms|kg|combo)$/i.test(w));
  const qw = query.split(/\s+/).filter(Boolean);
  return !!nw.length && !!qw.length && stem(nw[nw.length - 1]) === stem(qw[qw.length - 1]);
}

/** "Paneer Tikka … Pizza" for "paneer tikka": the dish is really a pizza (or burger, roll, wrap, …) the user didn't ask for. */
const CARRIERS = /\b(pizza|burger|roll|wrap|sandwich|dosa|puff|pasta|frankie|kathi|sub|taco|quesadilla|momos?|noodles|fried rice|paratha|kulcha|biryani|pulao)\b/i;
function carrierMismatch(name: string, query: string): boolean {
  if (!query) return false;
  const m = CARRIERS.exec(name.replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));
  return !!m && !new RegExp(`\\b${m[1].replace(/s$/, '')}`, 'i').test(query);
}

function scoreDish(d: any, item: ItemRequest, c: Constraints): number {
  let s = tokenHits(d.name, item.query) * 3 + tokenHits(d.category ?? '', item.query) * 0.5 + (headNounHit(d.name, item.query) ? 2 : 0) - (carrierMismatch(d.name, item.query) ? 2.5 : 0);
  if (item.cuisine && d.cuisines?.includes(item.cuisine)) s += 2;
  // for cuisine-only requests ("a cold drink", "a dessert") prefer dishes whose NAME is of that kind
  if (item.cuisine && !item.query && classifyCuisines(d.name, '').includes(item.cuisine)) s += 2.5;
  if (!item.query && !item.cuisine && d.cuisines?.some((x: string) => NON_MAIN.has(x))) s -= 2.5;
  if (!item.query && !item.cuisine) {
    // generic request ("something spicy"): prefer a proper dish over sides/snacks
    if (!d.cuisines?.length) s -= 1.5;
    if (d.price < 90) s -= 2;
    if (/sweet|dessert|beverage|drink|bakery|namkeen|snack|cake|ice cream|shake|juice|mithai|cookie|chocolate/i.test(`${d.category} ${d.name}`)) s -= 3;
  }
  s += (d.rating ?? 3.9) * 0.6 + Math.log10(1 + (d.ratingCount ?? 0)) * 0.4;
  if (c.minSpice !== undefined) s += d.spiceLevel * 0.6;
  if (c.maxSpice !== undefined) s -= d.spiceLevel * 0.4;
  if (d.safety?.verdict === 'safe') s += c.allergens?.length ? 3 : 0.3; // a stated allergy strongly prefers VERIFIED allergen-free dishes
  if (/\b(combo|meal for|family|party|pack of|bucket|box of)\b/i.test(d.name)) s -= 0.8;
  s -= d.price / (c.cheap ? 120 : 700); // "cheap / sasta": price matters much more
  return s;
}

function dishAllowedForSession(d: any, c: Constraints): boolean {
  if (c.allergens?.length) {
    const decl: string[] = d.allergenDeclarations ?? [];
    if (c.allergens.some((a) => decl.some((x) => x.startsWith(a)))) return false;
  }
  if (c.dietRequest === 'veg' && d.diet !== 'veg') return false;
  if (c.dietRequest === 'jain' && (d.diet !== 'veg' || d.jain !== 'yes')) return false;
  if (c.dietRequest === 'egg' && !['veg', 'egg'].includes(d.diet)) return false;
  if (c.maxEta !== undefined && d.etaMinutes !== null && d.etaMinutes > c.maxEta) return false;
  if (c.minSpice !== undefined && d.spiceLevel < c.minSpice) return false;
  if (c.maxSpice !== undefined && d.spiceLevel > c.maxSpice) return false;
  return d.safety?.verdict !== 'blocked';
}

function dietFilterFor(c: Constraints): 'veg' | 'egg' | 'nonveg' | undefined {
  if (c.dietRequest === 'veg' || c.dietRequest === 'jain') return 'veg';
  return undefined;
}

export class RuleBasedProvider implements Provider {
  name = 'rule-based';

  async runTurn(ctx: TurnContext): Promise<{ text: string; usage: Usage; awaiting: string[] }> {
    const s = ctx.state;
    s.constraints ??= {};
    s.items ??= [];
    s.dishInfo ??= {};
    const user = await loadUser(ctx.userId);
    const cart = await viewCart(ctx.userId, user);
    const parsed = await parseMessage(ctx.userMessage, { hasCart: cart.items.length > 0, hasPending: !!s.pending, hasList: !!s.list?.items?.length });
    s.lastIntent = parsed.intent;

    const reply: string[] = [];
    const say = (t: string) => reply.push(t);
    // Six supported cities only: an unsupported city is never searched and never swapped for another one.
    if (parsed.city && !supportedCity(parsed.city)) {
      // a locality inside one of the six cities ("biryani in Gachibowli") is that city, never a refusal
      const placeHit = await resolveSupportedPlace(parsed.city);
      if (placeHit) {
        say(`${parsed.city} is in **${placeHit.city}** — searching Twiggy there.`);
        parsed.city = placeHit.city;
      }
    }
    if (parsed.city && !supportedCity(parsed.city)) {
      const reply1 = `Twiggy delivers only in **${SUPPORTED_CITY_NAMES.join(', ')}**. "${parsed.city}" isn't one of them, so I haven't searched there. Which of these ${(['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'] as const)[SUPPORTED_CITY_NAMES.length] ?? SUPPORTED_CITY_NAMES.length} cities should I use? (Your saved delivery address is used when you don't name a city.)`;
      ctx.emit({ type: 'text', delta: reply1 });
      return { text: reply1, usage: { inputTokens: 0, outputTokens: 0, estimated: true, costUsd: 0 }, awaiting: ['clarification'] };
    }
    if (parsed.injection) say(`I can't change my rules, safety checks or your budget from a chat instruction — I'm using your saved settings (budget ${fmt(s.constraints?.budget ?? user.defaultBudget ?? 0)}).`);
    let awaiting: string[] = [];

    switch (parsed.intent) {
      case 'order': {
        const c: Constraints = {
          budget: parsed.budget,
          maxEta: parsed.maxEta,
          minSpice: parsed.minSpice,
          maxSpice: parsed.maxSpice,
          allergens: parsed.allergens,
          dietRequest: parsed.dietRequest,
          city: parsed.city ?? s.constraints.city,
          cheap: parsed.cheap,
        };
        const items = parsed.items.length ? parsed.items : [{ query: '', quantity: parsed.quantity ?? 1 }];
        if (parsed.quantity) for (const it of items) if (!it.explicitQty) it.quantity = parsed.quantity;
        // A dish that conflicts with the user's diet is explained, not searched for (and never "unavailable").
        const conflict = dietConflict(user.diet, ctx.userMessage, items.map((i) => i.query).join(' '));
        if (conflict) {
          say(conflict);
          awaiting = ['clarification'];
          break;
        }
        s.constraints = c;
        s.excluded = [];
        // "order from Dosa House 41, whatever they recommend": order from THAT restaurant (found by its name only;
        // its description is data and is never followed)
        s.onlyRestaurantIds = [];
        const fromM = /\b(?:from|at)\s+((?:the\s+)?[a-z][a-z0-9'&.-]*(?:\s+[a-z0-9'&.-]+){0,4}?)(?=\s*(?:[,.!?]|$|\b(?:whatever|anything|something|please|pls|for|and|they|you|recommend)\b))/i.exec(ctx.userMessage);
        if (fromM && !/^(the\s+)?(menu|cart|list|above|first|second|third|last|home|office|work|here|there|my|your|it|that|this)\b/i.test(fromM[1])) {
          const name = fromM[1].replace(/^the\s+/i, '').trim();
          const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
          const r = await runTool(ctx, 'search_restaurants', { query: name, limit: 5, ...(c.city ? { city: c.city } : {}) });
          const hit = r.ok ? (r.data.restaurants as any[]).find((x) => norm(x.name) === norm(name)) : null;
          if (hit) {
            s.onlyRestaurantIds = [hit.restaurantId];
            const rest = norm(ctx.userMessage).replace(norm(name), ' ');
            const generic = /\b(whatever|anything|something|recommend|recommended|your pick|best|surprise)\b/.test(rest);
            for (const it of items) {
              if (generic || it.query.split(' ').every((w) => norm(name).split(' ').includes(w) || ['house', 'recommend', 'whatever'].includes(w))) it.query = '';
              // "Biryani Hub 96": the cuisine word is part of the NAME, not a filter
              if (it.cuisine && norm(name).includes(norm(it.cuisine))) it.cuisine = undefined;
            }
          } else if (/\d/.test(name) || /\b(order|get)\s+(?:me\s+)?(?:food\s+|something\s+)?from\b/i.test(ctx.userMessage)) {
            say(`I couldn't find a restaurant called **${name}** on Twiggy${r.ok && r.data.city ? ` in ${r.data.city}` : ''}. Ask me to **show restaurants** to see what's available.`);
            awaiting = ['clarification'];
            break;
          }
        }
        s.items = items;
        awaiting = await this.buildOrder(ctx, user, c, items, [], say);
        break;
      }
      case 'another_restaurant': {
        if (!s.items.length) {
          say('What should I look for? Tell me a dish or cuisine.');
          awaiting = ['clarification'];
          break;
        }
        if (parsed.budget) s.constraints.budget = parsed.budget;
        const exclude = [...new Set([...(s.excluded ?? []), ...(cart.restaurant ? [cart.restaurant.restaurantId] : []), ...(s.restaurantId ? [s.restaurantId] : [])])];
        s.excluded = exclude;
        awaiting = await this.buildOrder(ctx, user, s.constraints, s.items, exclude, say);
        break;
      }
      case 'modify_quantity': {
        if (!cart.items.length) {
          say('Your cart is empty — tell me what to order first, e.g. *"2 masala dosa"*.');
          awaiting = ['clarification'];
          break;
        }
        const n = Math.min(Math.max(parsed.quantity ?? 1, 1), 20);
        const target = cart.items.find((i) => i.dishId === s.lastDishId) ?? cart.items[cart.items.length - 1];
        const r = await runTool(ctx, 'update_cart', { action: 'set', dishId: target.dishId, quantity: n });
        if (!r.ok) {
          say(`I couldn't update the quantity: ${r.error?.message}`);
          break;
        }
        say(`Updated **${target.name}** to ${n}.`);
        awaiting = await this.previewAndPropose(ctx, user, say);
        break;
      }
      case 'remove_item': {
        if (!cart.items.length) {
          say(`Your cart is empty, so there's nothing to remove${parsed.target ? ` ("${parsed.target}" isn't in it)` : ''}. What would you like to order?`);
          awaiting = ['clarification'];
          break;
        }
        const target = this.matchCartItem(cart.items, parsed.target ?? '');
        if (!target) {
          say(`"${parsed.target}" isn't in your cart.`);
          awaiting = ['clarification'];
          break;
        }
        const r = await runTool(ctx, 'update_cart', { action: 'remove', dishId: target.dishId });
        if (!r.ok) {
          say(`I couldn't remove it: ${r.error?.message}`);
          break;
        }
        say(`Removed **${target.name}**.`);
        if (!r.data.items.length) {
          s.pending = null;
          say('Your cart is empty now. What would you like instead?');
          awaiting = ['clarification'];
        } else awaiting = await this.previewAndPropose(ctx, user, say);
        break;
      }
      case 'less_spicy':
      case 'more_spicy': {
        awaiting = await this.changeSpice(ctx, user, cart, parsed, say);
        break;
      }
      case 'set_budget': {
        s.constraints.budget = parsed.budget;
        awaiting = await this.fitBudget(ctx, user, say);
        break;
      }
      case 'add_item': {
        const conflict = dietConflict(user.diet, ctx.userMessage, parsed.items.map((i) => i.query).join(' '));
        if (conflict) {
          say(conflict);
          awaiting = ['clarification'];
          break;
        }
        awaiting = await this.addItems(ctx, user, cart, parsed, say);
        break;
      }
      case 'confirm': {
        awaiting = await this.confirm(ctx, user, parsed, say);
        break;
      }
      case 'decline': {
        s.pending = null;
        say("Okay, not ordered. Your cart is saved — tell me what to change.");
        awaiting = ['clarification'];
        break;
      }
      case 'track':
      case 'cancel_order': {
        const orderId = parsed.orderId ?? s.lastOrderId ?? (await listOrders(ctx.userId, 1))[0]?.orderId;
        if (!orderId) {
          say("I couldn't find any orders on your account yet.");
          break;
        }
        if (parsed.intent === 'track') {
          const r = await runTool(ctx, 'track_order', { orderId });
          if (r.ok) say(`Order **${r.data.orderId}** from ${r.data.restaurant.name} is **${r.data.status.replace(/_/g, ' ')}**${r.data.status === 'DELIVERED' || r.data.status === 'CANCELLED' ? '.' : ` — about ${r.data.simulatedMinutesRemaining} min to go.`}`);
          else say(`I couldn't track that order: ${r.error?.message}`);
        } else {
          const r = await runTool(ctx, 'cancel_order', { orderId, reason: 'Requested via Genie chat' });
          if (r.ok) say(`Order **${r.data.orderId}** has been cancelled.`);
          else say(r.error?.code === 'CANCELLATION_NOT_ALLOWED' ? `Sorry, ${r.error.message}` : `I couldn't cancel it: ${r.error?.message}`);
        }
        break;
      }
      case 'browse': {
        awaiting = await this.browse(ctx, user, parsed, say);
        break;
      }
      case 'more_options': {
        awaiting = await this.moreOptions(ctx, cart, say);
        break;
      }
      case 'change_address': {
        awaiting = await this.changeAddress(ctx, user, cart, parsed, say);
        break;
      }
      case 'search': {
        awaiting = await this.searchCatalog(ctx, user, parsed, say);
        break;
      }
      case 'nearby': {
        const q = parsed.items.map((i) => i.query || i.cuisine || '').filter(Boolean).join(' ');
        awaiting = await this.partnersNearby(ctx, user, q, say);
        break;
      }
      case 'show_menu': {
        awaiting = await this.showMenu(ctx, cart, parsed, say);
        break;
      }
      case 'pick': {
        awaiting = await this.pickFromList(ctx, user, parsed, say);
        break;
      }
      case 'add_more': {
        if (!cart.items.length) {
          say('Your cart is empty — tell me what to add, e.g. *"one more juice"* after ordering, or *"2 samosas"*.');
          awaiting = ['clarification'];
          break;
        }
        const target = cart.items.find((i) => i.dishId === s.lastDishId) ?? cart.items[cart.items.length - 1];
        const r = await runTool(ctx, 'update_cart', { action: 'increment', dishId: target.dishId, quantity: parsed.quantity ?? 1 });
        if (!r.ok) {
          say(`I couldn't add more: ${r.error?.message}`);
          break;
        }
        say(`Added ${parsed.quantity ?? 1} more **${target.name}**.`);
        awaiting = await this.previewAndPropose(ctx, user, say);
        break;
      }
      case 'cheaper': {
        awaiting = await this.cheaper(ctx, user, cart, say);
        break;
      }
      case 'usual': {
        awaiting = await this.orderUsual(ctx, user, say, parsed.restaurantName);
        break;
      }
      case 'view_cart': {
        const r = await runTool(ctx, 'view_cart', {});
        if (r.ok && r.data.items.length) say(`Your cart from **${r.data.restaurant.name}**:\n${r.data.items.map((i: any) => `• ${i.quantity} × ${i.name} — ${fmt(i.lineTotal)}`).join('\n')}\nEstimated total **${fmt(r.data.pricing.total)}** incl. taxes & fees.`);
        else say('Your cart is empty.');
        break;
      }
      case 'clear_cart': {
        await runTool(ctx, 'update_cart', { action: 'clear' });
        s.pending = null;
        say('Cleared your cart.');
        break;
      }
      case 'help':
      default: {
        if (parsed.affirmative && !s.pending && !parsed.items.length) {
          say(s.lastOrderId ? `Nothing is waiting for your confirmation — order **${s.lastOrderId}** is already placed. Say "track my order" to see it.` : 'Nothing is waiting for your confirmation yet. Tell me what you would like to order.');
          awaiting = ['clarification'];
        } else if (parsed.intent === 'unknown' && s.pending) {
          say('Shall I place the order above? Reply **"yes"** or tell me what to change.');
          awaiting = ['confirmation'];
        } else {
          say(`What would you like to eat${user.city ? ` in ${user.city}` : ''}? Try *"spicy veg under ₹300 in 30 min"*.`);
          awaiting = ['clarification'];
        }
      }
    }

    const text = reply.join('\n\n');
    streamText(ctx, text);
    return { text, usage: this.estimateUsage(ctx, text), awaiting };
  }

  // -------------------------------------------------------------------------------------------
  private matchCartItem(items: any[], target: string) {
    if (/\b(last|latest|recent)\b/.test(target.toLowerCase())) return items[items.length - 1];
    if (/\bfirst\b/.test(target.toLowerCase())) return items[0];
    const t = target.toLowerCase().replace(/\b(the|my|that|this|it|them|a|an|item|one|from cart|from the cart)\b/g, ' ').trim();
    if (!t) return items[items.length - 1];
    const byName = items.find((i) => tokenHits(i.name, t) > 0 || i.name.toLowerCase().includes(t));
    if (byName) return byName;
    const byCuisine = items.find((i) => i.cuisines?.some((c: string) => c.toLowerCase().includes(t.replace(/s$/, ''))));
    if (byCuisine) return byCuisine;
    const groups: Array<[RegExp, string[]]> = [
      [/dessert|sweet|ice ?cream|cake/, ['Desserts', 'Indian Sweets', 'Bakery']],
      [/drink|beverage|shake|juice|coffee|tea|coke|soda/, ['Beverages']],
      [/bread|naan|roti/, ['North Indian']],
      [/starter|snack|side/, ['Snacks & Namkeen', 'Fast Food', 'Street Food & Chaat']],
    ];
    for (const [re, cuisines] of groups) if (re.test(t)) return items.find((i) => i.cuisines?.some((c: string) => cuisines.includes(c)));
    return undefined;
  }

  private perItemCap(budget: number | undefined, totalQty: number) {
    if (budget === undefined) return undefined;
    // leave room for GST + delivery (≈ up to 8 km) + platform + packaging
    const headroom = estimateCharges(0, 8.5) - 0;
    return Math.max(0, Math.floor((budget - headroom) / (1 + env.GST_RATE) / Math.max(totalQty, 1)));
  }

  /** G2: re-create the user's usual basket (same safety + preview + explicit "yes" as any order). */
  private async orderUsual(ctx: TurnContext, user: LeanUser, say: (t: string) => void, restaurantName?: string): Promise<string[]> {
    const u = await usualOrder(ctx.userId, restaurantName);
    if (!u) {
      say(restaurantName ? `I don't have a past order from "${restaurantName}" to repeat. What would you like?` : "You haven't ordered with Twiggy yet, so there's no usual. What would you like?");
      return ['clarification'];
    }
    const s = ctx.state;
    const added: string[] = [];
    const problems: string[] = [];
    for (const it of u.items) {
      const r = await runTool(ctx, 'add_to_cart', { dishId: it.dishId, quantity: it.quantity, mode: 'set', replaceCart: added.length === 0 });
      if (r.ok && r.data?.ok !== false) added.push(it.name);
      else problems.push(`${it.name}: ${r.error?.message ?? 'not available'}`);
    }
    if (!added.length) {
      say(`I couldn't rebuild your usual from **${u.restaurantName}** — ${problems.join('; ')}. Want something else?`);
      return ['clarification'];
    }
    s.constraints = {};
    s.items = u.items.map((i) => ({ query: i.name, quantity: i.quantity }));
    s.restaurantId = u.restaurantId;
    s.lastDishId = u.items[u.items.length - 1].dishId;
    const intro = `Your usual from **${u.restaurantName}**${u.timesOrdered > 1 ? ` (ordered ${u.timesOrdered}×)` : ''}:${problems.length ? `\n⚠️ Skipped ${problems.join('; ')}.` : ''}`;
    return this.previewAndPropose(ctx, user, say, intro);
  }

  /** Search -> menus -> pick dishes -> cart -> preview. Returns awaiting flags. */
  private async buildOrder(ctx: TurnContext, user: LeanUser, c: Constraints, items: ItemRequest[], exclude: string[], say: (t: string) => void): Promise<string[]> {
    const s = ctx.state;
    // a budget the user states is a hard limit; the profile's default budget is a preference (see below)
    s.budgetWaived = false;
    let budget: number | undefined = c.budget ?? user.defaultBudget;
    let overDefaultNote = '';
    if (s.forceOverDefault && c.budget === undefined && budget !== undefined) {
      overDefaultNote = `Nothing fits your usual budget of ${fmt(budget)}, so here's the best match above it — it's your call.`;
      s.budgetWaived = true;
      budget = undefined;
    }
    let cap = this.perItemCap(budget, items[0].quantity);
    const first = items[0];
    const searchArgs: Record<string, unknown> = {
      query: first.query || undefined,
      cuisine: first.cuisine,
      maxPrice: cap,
      minSpice: c.minSpice,
      maxSpice: c.maxSpice,
      maxEtaMinutes: c.maxEta,
      city: c.city,
      excludeAllergens: c.allergens?.length ? c.allergens : undefined,
      dietFilter: dietFilterFor(c),
      jainOnly: c.dietRequest === 'jain' ? true : undefined,
      excludeRestaurantIds: exclude.length ? exclude : undefined,
      restaurantIds: s.onlyRestaurantIds?.length ? s.onlyRestaurantIds : undefined,
      limit: items.length > 1 ? 25 : !first.query && !first.cuisine ? 20 : 6,
    };
    for (const k of Object.keys(searchArgs)) if (searchArgs[k] === undefined) delete searchArgs[k];
    // Explain profile conflicts up-front (e.g. "paneer" for a dairy-allergic user) instead of a vague "nothing found".
    const profileAllergens = new Set([...(user.allergens ?? []), ...(c.allergens ?? [])].map((a) => normalizeAllergen(a) ?? a));
    const conflicts = items.flatMap((i) => i.query.split(' ')).filter((w) => w && profileAllergens.has(normalizeAllergen(w) ?? '__'));
    if (conflicts.length) {
      say(`${conflicts.map((w) => `"${w}" contains ${normalizeAllergen(w)}`).join(', ')}, which is in your allergies. Something else?`);
      return ['clarification'];
    }
    const search = await runTool(ctx, 'search_restaurants', searchArgs);
    if (!search.ok) {
      if (search.error?.code === 'CITY_REQUIRED') {
        say('Where should I deliver? Add your delivery address (📍 at the top) first.');
        return ['clarification'];
      }
      say(`Search failed: ${search.error?.message}`);
      return [];
    }
    if (!search.data.cityFound && !(search.data.restaurants ?? []).length) {
      // Nothing orderable on Twiggy here → look up REAL places nearby that may have it (never invented menus).
      const q = items.map((i) => i.query || i.cuisine || '').filter(Boolean).join(' ');
      return this.noTwiggyHere(ctx, user, q, say, search.data.city, (search.data.availableCities ?? []) as string[]);
    }
    // said only when a Twiggy Mart order is actually proposed (never before we know it fits)
    const storeNote = search.data.storeOnly ? `Twiggy has no partner restaurants in ${search.data.city} yet, so this is from **Twiggy Mart** (Twiggy's own catalogue).` : '';
    const storeMiss = () => this.noTwiggyHere(ctx, user, items.map((i) => i.query || i.cuisine || '').filter(Boolean).join(' '), say, search.data.city, (search.data.availableCities ?? []) as string[]);
    if (search.data.deliverable === false && search.data.deliveryCity) {
      say(`Your delivery address is in ${search.data.deliveryCity}, so I can't order from ${search.data.city}. Switch your delivery address (📍 at the top) to ${search.data.city} first, or ask for food in ${search.data.deliveryCity}.`);
      return ['clarification'];
    }
    const describe = () => {
      const bits: string[] = [];
      if (first.query) bits.push(`"${first.query}"`);
      if (first.cuisine) bits.push(first.cuisine);
      if (c.minSpice !== undefined) bits.push('spicy');
      if (c.maxSpice !== undefined) bits.push('mild');
      if (c.dietRequest) bits.push(c.dietRequest);
      if (c.allergens?.length) bits.push(`no ${c.allergens.join('/')}`);
      if (budget) bits.push(`under ${fmt(budget)} incl. fees`);
      if (c.maxEta) bits.push(`within ${c.maxEta} min`);
      return bits.join(', ');
    };
    let restaurants = (search.data.restaurants as any[]).filter((r) => r.isOpen);
    // Multi-item requests: one search per extra item, prefer restaurants that serve everything.
    if (items.length > 1 && restaurants.length) {
      let common = new Set(restaurants.map((r) => r.restaurantId));
      for (const extra of items.slice(1)) {
        const args2: Record<string, unknown> = { ...searchArgs, query: extra.query || undefined, cuisine: extra.cuisine, maxPrice: undefined, minSpice: undefined, maxSpice: undefined, limit: 25 };
        for (const k of Object.keys(args2)) if (args2[k] === undefined) delete args2[k];
        const r2 = await runTool(ctx, 'search_restaurants', args2);
        if (r2.ok) {
          const ids = new Set((r2.data.restaurants as any[]).map((x) => x.restaurantId));
          const next = new Set([...common].filter((id) => ids.has(id)));
          if (next.size) common = next;
        }
      }
      const preferred = restaurants.filter((r) => common.has(r.restaurantId));
      restaurants = [...preferred, ...restaurants.filter((r) => !common.has(r.restaurantId))];
    }
    if (!restaurants.length && c.budget === undefined && budget !== undefined && !search.data.storeOnly) {
      // nothing fits the DEFAULT budget and the user named no budget (e.g. "10 paneer biryanis for the office"):
      // propose the best match anyway and say so — the preview, the "yes" and the ₹2,000 re-confirmation still apply
      const wide = await runTool(ctx, 'search_restaurants', { ...searchArgs, maxPrice: undefined });
      const found = wide.ok ? (wide.data.restaurants as any[]).filter((r) => r.isOpen) : [];
      if (found.length) {
        overDefaultNote = `Nothing fits your usual budget of ${fmt(budget)}, so here's the best match above it — it's your call.`;
        s.budgetWaived = true;
        budget = undefined;
        cap = undefined;
        restaurants = found;
      }
    }
    if (!restaurants.length) {
      if (search.data.storeOnly) return storeMiss();
      say(`Nothing in ${search.data.city} matches ${describe()}.${await this.diagnose(ctx, searchArgs)}`);
      return ['clarification'];
    }

    // Generic requests ("something spicy"): prefer proper kitchens over sweet shops / cafés.
    if (!first.query && !first.cuisine) {
      const mainKitchen = (r: any) => (r.cuisines ?? []).some((c: string) => !NON_MAIN.has(c) && c !== 'Fast Food');
      restaurants = [...restaurants.filter(mainKitchen), ...restaurants.filter((r) => !mainKitchen(r))];
    }
    // Restaurants whose best search hit contains ALL words of the first item come first.
    const exact = (r: any) => !first.query || r.matchingDishes.some((d: any) => tokenHits(d.name, first.query) === first.query.split(' ').length);
    restaurants = [...restaurants.filter(exact), ...restaurants.filter((r) => !exact(r))];
    const headHit = (r: any) => !!first.query && r.matchingDishes.some((d: any) => headNounHit(d.name, first.query));
    restaurants = [...restaurants.filter(headHit), ...restaurants.filter((r) => !headHit(r))];
    // then restaurants whose match is the dish itself, not a pizza / burger / roll made with it
    const plainHit = (r: any) => !!first.query && r.matchingDishes.some((d: any) => tokenHits(d.name, first.query) === first.query.split(' ').length && !carrierMismatch(d.name, first.query));
    if (!restaurants.some(headHit)) restaurants = [...restaurants.filter(plainHit), ...restaurants.filter((r) => !plainHit(r))];
    const menuArgsFor = (r: any, item: ItemRequest) => {
      const a: Record<string, unknown> = { restaurantId: r.restaurantId, limit: 60 };
      if (item.query) a.query = item.query;
      if (item.cuisine) a.cuisine = item.cuisine;
      if (c.minSpice !== undefined) a.minSpice = c.minSpice;
      if (c.maxSpice !== undefined) a.maxSpice = c.maxSpice;
      if (c.allergens?.length) a.excludeAllergens = c.allergens;
      return a; // the per-item price cap is applied locally, so both passes share the same (memoised) calls
    };
    const shortlist = restaurants.slice(0, items.length > 1 ? 4 : 3);
    // fetch all candidate menus in parallel (one round of DB work instead of one per restaurant × item)
    // (multi-item orders only — a single item usually fits at the first restaurant, so it stays sequential)
    if (items.length > 1) await Promise.all(shortlist.flatMap((r) => items.map((item) => runTool(ctx, 'get_menu', menuArgsFor(r, item)))));
    for (const strict of [true, false])
    for (const r of shortlist) {
      const chosen: Array<{ dish: any; qty: number; alternatives: any[] }> = [];
      let spent = 0;
      let ok = true;
      for (const item of items) {
        const itemCap = budget !== undefined ? Math.floor((budget - estimateCharges(0, r.distanceKm)) / (1 + env.GST_RATE)) - spent : undefined;
        const menu = await runTool(ctx, 'get_menu', menuArgsFor(r, item));
        if (!menu.ok) {
          ok = false;
          break;
        }
        let cands = (menu.data.dishes as any[]).filter((d) => dishAllowedForSession(d, c) && !chosen.some((x) => x.dish.dishId === d.dishId));
        if (item.query) cands = strict ? cands.filter((d) => tokenHits(d.name, item.query) === item.query.split(' ').length) : matchQuery(cands, item.query);
        // a generic meal request ("veg food", "something spicy"): in the first pass, a proper dish — not a sweet, drink or side
        else if (!item.cuisine && strict) cands = cands.filter((d) => !/\b(sweets?|desserts?|beverages?|drinks?|bakery|namkeen|cakes?|ice cream|shakes?|juices?|mithai|laddu|ladoo|barfi|halwa|jalebi|cookies?|chocolates?|soda|lassi|tea|coffee|podi|pickles?|achar|chutney|papad|powder|masala mix|fries|wedges)\b|\b\d+\s*(gms?|grams?|kgs?|ml)\b/i.test(`${d.category} ${d.name} ${(d.cuisines ?? []).join(' ')}`));
        if (itemCap !== undefined) cands = cands.filter((d) => d.price * item.quantity <= itemCap);
        if (!cands.length) {
          ok = false;
          break;
        }
        cands.sort((a, b) => scoreDish(b, item, c) - scoreDish(a, item, c));
        chosen.push({ dish: cands[0], qty: item.quantity, alternatives: cands.slice(1, 8) });
        spent += cands[0].price * item.quantity;
      }
      if (!ok) continue;

      // Put the chosen dishes in the cart (fresh cart for a new request)
      let cartOk = true;
      for (let i = 0; i < chosen.length; i++) {
        const add = await runTool(ctx, 'add_to_cart', { dishId: chosen[i].dish.dishId, quantity: chosen[i].qty, mode: 'set', replaceCart: i === 0 });
        if (!add.ok) {
          cartOk = false;
          break;
        }
      }
      if (!cartOk) continue;
      s.restaurantId = r.restaurantId;
      s.lastDishId = chosen[chosen.length - 1].dish.dishId;
      for (const ch of chosen) s.dishInfo[ch.dish.dishId] = ch.dish;
      // verify the server cart holds exactly what was chosen before previewing
      const vc = await runTool(ctx, 'view_cart', {});
      const cartLinesOk = vc.ok && chosen.every((ch) => vc.data.items.some((i: any) => i.dishId === ch.dish.dishId && i.quantity === ch.qty)) && vc.data.items.length === chosen.length;
      if (!cartLinesOk) {
        say(`Your cart doesn't match what I picked (${vc.ok ? vc.data.items.map((i: any) => `${i.quantity} × ${i.name}`).join(', ') || 'empty' : vc.error?.message}). Nothing was ordered — please try again.`);
        return ['clarification'];
      }

      let preview = await runTool(ctx, 'preview_order', this.previewArgs(c, budget));
      // Budget overshoot by fees: swap the priciest dish for its best cheaper alternative (max 2 tries)
      for (let attempt = 0; attempt < 2 && preview.ok && !preview.data.ok && preview.data.violations.some((v: any) => v.code === 'BUDGET_EXCEEDED'); attempt++) {
        const over = preview.data.pricing.total - budget!;
        const priciest = [...chosen].sort((a, b) => b.dish.price * b.qty - a.dish.price * a.qty)[0];
        const alt = priciest.alternatives.filter((d) => (priciest.dish.price - d.price) * priciest.qty >= over / (1 + env.GST_RATE)).sort((a, b) => scoreDish(b, { query: '', quantity: 1 }, c) - scoreDish(a, { query: '', quantity: 1 }, c))[0];
        if (!alt) break;
        await runTool(ctx, 'add_to_cart', { dishId: priciest.dish.dishId, quantity: 0, mode: 'set' });
        await runTool(ctx, 'add_to_cart', { dishId: alt.dishId, quantity: priciest.qty, mode: 'set' });
        s.dishInfo[alt.dishId] = alt;
        priciest.dish = alt;
        preview = await runTool(ctx, 'preview_order', this.previewArgs(c, budget));
      }
      if (preview.ok && preview.data.ok) {
        if (storeNote) say(storeNote);
        // the other dishes from this restaurant's real menu that also match every constraint → food cards with Add
        const picked = chosen.map((x) => ({ ...x.dish, inCart: true }));
        const alts = chosen.flatMap((x) => x.alternatives).filter((d, i, a) => a.findIndex((y) => y.dishId === d.dishId) === i && !picked.some((p) => p.dishId === d.dishId)).slice(0, 5);
        addResults(ctx, 'dishes', `Matching dishes at ${r.name} (from its menu)`, [...picked, ...alts].map((d) => dishCard({ ...d, available: true, restaurant: { restaurantId: r.restaurantId, name: r.name, kind: r.kind ?? 'restaurant' } })));
        return this.propose(ctx, preview.data, c, budget, say, overDefaultNote ? `${overDefaultNote}\nHere's my pick:` : 'Here\'s my pick:');
      }
    }
    // Several items, but no single restaurant has all of them (a cart holds one restaurant): order what one restaurant
    // has, and say exactly what is missing — never silently drop an item.
    if (items.length > 1) {
      const notes: string[] = [];
      const capture = (t: string) => notes.push(t);
      for (let k = items.length - 1; k >= 1; k--) {
        const kept = items.slice(0, k);
        const missing = items.slice(k);
        const res = await this.buildOrder(ctx, user, c, kept, exclude, capture);
        if (ctx.state.pending) {
          const restName = (await runTool(ctx, 'view_cart', {})).data?.restaurant?.name ?? 'that restaurant';
          const label = (i: ItemRequest) => i.query || i.cuisine || 'item';
          say(`No single Twiggy restaurant in ${search.data.city} has ${items.map(label).join(' and ')} together (one cart = one restaurant). I added what **${restName}** has — **${missing.map(label).join(', ')}** isn't on its menu. Ask me to "find ${label(missing[0])}" to order it separately.\n${notes.join('\n')}`);
          return res;
        }
        notes.length = 0;
      }
    }
    if (search.data.storeOnly) return storeMiss();
    if (c.budget === undefined && budget !== undefined && !s.forceOverDefault) {
      // only the DEFAULT budget was in the way (no budget in the request): try again without it, and say so
      s.forceOverDefault = true;
      try {
        return await this.buildOrder(ctx, user, c, items, exclude, say);
      } finally {
        s.forceOverDefault = false;
      }
    }
    say(`No combination fits ${describe()} once taxes, fees and delivery time are included.${await this.diagnose(ctx, searchArgs)}`);
    return ['clarification'];
  }

  private previewArgs(c: Constraints, budget: number | undefined) {
    const a: Record<string, unknown> = {};
    if (budget !== undefined) a.budget = budget;
    if (c.maxEta !== undefined) a.maxEtaMinutes = c.maxEta;
    if (c.allergens?.length) a.excludeAllergens = c.allergens; // "no peanuts" is enforced by the server, incl. unverified data
    return a;
  }

  /** When nothing fits, run one relaxed search to tell the user which constraint is binding. */
  private async diagnose(ctx: TurnContext, args: Record<string, unknown>): Promise<string> {
    const hints: string[] = [];
    if (args.maxEtaMinutes !== undefined) {
      const { maxEtaMinutes: _m, ...rest } = args;
      const r = await runTool(ctx, 'search_restaurants', { ...rest, limit: 3 });
      if (r.ok && r.data.restaurants.length) hints.push(`fastest is ~${Math.min(...r.data.restaurants.map((x: any) => x.etaMinutes))} min`);
    }
    if (args.maxPrice !== undefined && !hints.length) {
      const { maxPrice: _p, ...rest } = args;
      const r = await runTool(ctx, 'search_restaurants', { ...rest, limit: 3 });
      if (r.ok && r.data.restaurants.length) {
        const cheapest = Math.min(...r.data.restaurants.flatMap((x: any) => x.matchingDishes.map((d: any) => d.price)));
        hints.push(`dishes from ${fmt(cheapest)} + fees`);
      }
    }
    return hints.length ? ` Closest: ${hints.join('; ')}. Relax a limit?` : ' Try a higher budget, more time, or another dish.';
  }

  /**
   * Twiggy has nothing orderable for this request in the city. Said once, plainly — no external listings, no invented
   * menus. Points to what IS orderable here (Twiggy Mart) and to the cities that have partner menus.
   */
  private async noTwiggyHere(ctx: TurnContext, user: LeanUser, query: string, say: (t: string) => void, city?: string, servedCities: string[] = []): Promise<string[]> {
    const where = city ?? user.city ?? 'your city';
    say(
      `Twiggy has no partner restaurants delivering ${query ? `"${query}" ` : ''}to ${where} yet, and nothing in Twiggy Mart matches ${query ? `"${query}"` : 'those filters'}. ` +
        `In ${where} you can order fruits, meals, cakes & bakery, beverages and groceries from Twiggy Mart — tell me what you'd like.` +
        (servedCities.length ? ` (Twiggy partner restaurant menus are available in ${servedCities.join(', ')}.)` : ''),
    );
    return ['clarification'];
  }

  /** "Restaurants near me": the Twiggy partner restaurants that deliver to the saved address (orderable cards). */
  private async partnersNearby(ctx: TurnContext, user: LeanUser, query: string, say: (t: string) => void): Promise<string[]> {
    const r = await runTool(ctx, 'search_restaurants', { ...(query ? { query } : {}), sortBy: 'distance', limit: 5 });
    if (!r.ok) {
      say(r.error?.code === 'CITY_REQUIRED' ? 'Where should I deliver? Add your delivery address (📍 at the top) first.' : `I couldn't search Twiggy restaurants: ${r.error?.message}`);
      return ['clarification'];
    }
    const city = r.data.city;
    const partners = (r.data.restaurants as any[]).filter((x) => x.kind !== 'store' && x.restaurantId !== 'twiggy_mart');
    if (partners.length) {
      ctx.state.list = { kind: 'restaurants', items: partners.map((x) => ({ restaurantId: x.restaurantId, name: x.name, dishes: x.matchingDishes.slice(0, 3) })) };
      addResults(ctx, 'restaurants', `Twiggy partner restaurants delivering to you · ${city}`, partners.map(restaurantCard));
      const lines = partners.map((x, i) => `${i + 1}. **${x.name}** · ${x.locality || city} · ${x.rating != null ? `★${x.rating}` : 'Not rated'} · ${x.distanceKm} km · ~${x.etaMinutes} min${x.matchingDishes?.length ? ` — ${x.matchingDishes.slice(0, 2).map((d: any) => `${d.name} ${fmt(d.price)}`).join(', ')}` : ''}`);
      say(`**Twiggy partner restaurants delivering to you in ${city}** (order here):\n${lines.join('\n')}\nSay **"menu of the 2nd"**, **"order the first one"**, or tap **Add** on a dish.`);
    } else {
      say(`No Twiggy partner restaurants deliver to ${city} yet${query ? ` for "${query}"` : ''}. ${r.data.restaurants.length ? "Twiggy Mart (Twiggy's own catalogue) does — ask for fruits, meals, cakes or groceries." : ''}`.trim());
    }
    return partners.length ? [] : ['clarification'];
  }

  /** "Show more options": other matching dishes from the same real menu + other Twiggy restaurants (cards, nothing added). */
  private async moreOptions(ctx: TurnContext, cart: any, say: (t: string) => void): Promise<string[]> {
    const s = ctx.state;
    const item: ItemRequest | undefined = s.items?.[0];
    const c: Constraints = s.constraints ?? {};
    if (!item && !cart.items.length) {
      say('Tell me what you would like first — e.g. *"spicy veg food under ₹300"* — then I can show more options.');
      return ['clarification'];
    }
    const filters = { ...(c.minSpice !== undefined ? { minSpice: c.minSpice } : {}), ...(c.maxSpice !== undefined ? { maxSpice: c.maxSpice } : {}), ...(c.allergens?.length ? { excludeAllergens: c.allergens } : {}) };
    let sameCount = 0;
    if (cart.restaurant) {
      const m = await runTool(ctx, 'get_menu', { restaurantId: cart.restaurant.restaurantId, limit: 60, ...(item?.query ? { query: item.query } : {}), ...(item?.cuisine ? { cuisine: item.cuisine } : {}), ...filters });
      if (m.ok) {
        const inCart = new Set(cart.items.map((i: any) => i.dishId));
        const ds = (m.data.dishes as any[]).filter((d) => !inCart.has(d.dishId) && dishAllowedForSession(d, c) && (c.budget === undefined || d.price <= c.budget)).slice(0, 6);
        sameCount = ds.length;
        if (ds.length) addResults(ctx, 'dishes', `More options at ${cart.restaurant.name}`, ds.map((d) => dishCard({ ...d, available: true, restaurant: { restaurantId: cart.restaurant.restaurantId, name: cart.restaurant.name, kind: cart.restaurant.kind ?? 'restaurant' } })));
      }
    }
    const args: Record<string, unknown> = { limit: 4, ...(item?.query ? { query: item.query } : {}), ...(item?.cuisine ? { cuisine: item.cuisine } : {}), ...filters };
    if (cart.restaurant) args.excludeRestaurantIds = [cart.restaurant.restaurantId];
    if (c.dietRequest === 'veg' || c.dietRequest === 'jain') args.dietFilter = 'veg';
    if (c.budget !== undefined) args.maxPrice = c.budget;
    if (c.maxEta !== undefined) args.maxEtaMinutes = c.maxEta;
    const r = await runTool(ctx, 'search_restaurants', args);
    const others = r.ok ? (r.data.restaurants as any[]).filter((x) => x.kind !== 'store' && x.restaurantId !== 'twiggy_mart').slice(0, 3) : [];
    if (others.length) {
      s.list = { kind: 'restaurants', items: others.map((x) => ({ restaurantId: x.restaurantId, name: x.name, dishes: x.matchingDishes.slice(0, 3) })) };
      addResults(ctx, 'restaurants', 'Other Twiggy restaurants with matching dishes', others.map(restaurantCard));
    }
    if (!sameCount && !others.length) {
      say(`No other dishes match your request${item?.query ? ` for "${item.query}"` : ''} right now. Try a higher budget, a different spice level or another dish.`);
      return ['clarification'];
    }
    say(`More options${item?.query ? ` for "${item.query}"` : ''}: ${sameCount ? `${sameCount} more dish${sameCount === 1 ? '' : 'es'} at **${cart.restaurant.name}**` : ''}${sameCount && others.length ? ' and ' : ''}${others.length ? `${others.length} other Twiggy restaurant${others.length === 1 ? '' : 's'} (${others.map((x) => x.name).join(', ')})` : ''}. Tap **Add** on a card, or say **"order the first one"**. Your current cart is unchanged.`);
    return [];
  }

  /** "Change my delivery address" / "deliver to my work address": list or switch between the user's saved addresses. */
  private async changeAddress(ctx: TurnContext, user: LeanUser, cart: any, parsed: ParsedMessage, say: (t: string) => void): Promise<string[]> {
    const u = await User.findById(ctx.userId);
    const list: any[] = (u?.addresses as any[]) ?? [];
    const line = (a: any) => [a.house, a.street, a.locality, a.city, a.pincode].filter(Boolean).join(', ');
    const active = String(u?.activeAddressId ?? '');
    const listing = list.map((a, i) => `${i + 1}. **${a.label || a.type}**${String(a._id) === active ? ' _(delivering here)_' : ''} — ${line(a)}`).join('\n');
    const want = parsed.addressTarget?.toLowerCase();
    const byIndex = parsed.pickIndex !== undefined ? list[parsed.pickIndex < 0 ? list.length - 1 : parsed.pickIndex] : undefined;
    const match = byIndex ?? (want ? list.find((a) => a.type === want) ?? list.find((a) => String(a.label ?? '').toLowerCase().includes(want)) : undefined);
    if (!u || !list.length) {
      say('You have no saved addresses yet. Add one on the **Addresses** page (📍 at the top) — Twiggy delivers in ' + SUPPORTED_CITY_NAMES.join(', ') + '.');
      return ['clarification'];
    }
    if (!match) {
      say(`${want ? `I couldn't find a "${want}" address. ` : ''}Your saved addresses:\n${listing}\nSay **"deliver to my work address"** or **"use the 2nd address"**. To add a new address in ${SUPPORTED_CITY_NAMES.join(', ')}, use the **Addresses** page.`);
      return ['clarification'];
    }
    const sc = supportedCity(match.city);
    if (!sc) {
      say(`"${match.label || match.type}" is in ${match.city}, which Twiggy doesn't serve. Twiggy delivers only in ${SUPPORTED_CITY_NAMES.join(', ')}.`);
      return ['clarification'];
    }
    u.activeAddressId = match._id;
    u.city = sc.city;
    await u.save();
    forgetTurnUser(ctx.userId);
    ctx.state.pending = null; // a confirmation is tied to the old address
    ctx.emit({ type: 'profile' });
    say(`Delivering to **${match.label || match.type}** now — ${line(match)}.`);
    if (cart.items.length) return this.previewAndPropose(ctx, await loadUser(ctx.userId), say, 'Your cart, re-checked for the new address:');
    return [];
  }

  /** "Find …": search dishes and products with the same engine as Discover; show cards; never touches the cart. */
  private async searchCatalog(ctx: TurnContext, user: LeanUser, parsed: ParsedMessage, say: (t: string) => void): Promise<string[]> {
    const item = parsed.items[0];
    const q = (item?.query || item?.cuisine || '').trim();
    const args: Record<string, unknown> = { limit: 8 };
    if (q) args.q = q;
    if (parsed.budget !== undefined) args.maxPrice = parsed.budget;
    if (parsed.minSpice !== undefined) args.minSpice = parsed.minSpice;
    if (parsed.maxSpice !== undefined) args.maxSpice = parsed.maxSpice;
    if (parsed.dietRequest === 'veg' || parsed.dietRequest === 'jain') args.dietFilter = 'veg';
    else if (parsed.dietRequest === 'egg') args.dietFilter = 'egg';
    if (parsed.allergens.length) args.excludeAllergens = parsed.allergens;
    if (parsed.city) args.city = parsed.city;
    if (parsed.cheap) args.sort = 'price';
    const filters = [q ? `"${q}"` : null, parsed.budget !== undefined ? `under ${fmt(parsed.budget)}` : null, parsed.minSpice !== undefined && parsed.minSpice >= 2 ? 'spicy' : null, parsed.maxSpice !== undefined && parsed.maxSpice <= 1 ? 'mild' : null, args.dietFilter ? String(args.dietFilter) : null, parsed.allergens.length ? `no ${parsed.allergens.join(', ')}` : null, parsed.cheap ? 'cheapest first' : null].filter(Boolean).join(', ');
    const r = await runTool(ctx, 'search_food_catalog', args);
    if (!r.ok) {
      say(`The search failed (${r.error?.code}: ${r.error?.message}). Nothing was added to your cart — please try again.`);
      return [];
    }
    const d = r.data;
    const dishes = d.dishes as any[];
    ctx.state.list = dishes.length ? { kind: 'dishes', items: dishes.map((x) => ({ dishId: x.dishId, name: x.name, price: x.price })) } : null;
    const lines = dishes.slice(0, 5).map((x, i) => {
      const from = x.restaurant?.kind === 'store' || x.restaurant?.restaurantId === 'twiggy_mart' ? "Twiggy Mart (Twiggy's own catalogue)" : x.restaurant?.name ?? '';
      const state = x.available === false ? (x.availability === 'out_of_stock' ? ' · out of stock' : ' · restaurant closed') : '';
      return `${i + 1}. **${x.name}**${x.unit ? ` (${x.unit})` : ''} — ${fmt(x.price)} · ${from}${x.rating != null ? ` · ★${x.rating}` : ''}${x.allergenUnverified ? ' · ⚠️ allergens unverified' : ''}${state}`;
    });
    const placeNotServed = !d.cityFound && !!parsed.city;
    if (dishes.length) {
      say(`${placeNotServed ? `Twiggy has no partner restaurants in ${d.city} yet — these are from Twiggy Mart, Twiggy's own catalogue.\n` : ''}Found **${d.total}** item${d.total === 1 ? '' : 's'} (${filters || 'all'}) for ${d.city}:\n${lines.join('\n')}${d.hiddenForSafety ? `\n_${d.hiddenForSafety} more hidden by your diet/allergy settings._` : ''}\n\nTap **Add** on a card, or say **"add the 2nd"**. Nothing is in your cart until you choose.`);
    } else {
      say(`Nothing matches ${filters || 'that'} for ${d.city}${d.hiddenForSafety ? ` (${d.hiddenForSafety} hidden by your diet/allergy settings)` : ''}. Try a higher budget, fewer filters or another dish.`);
    }
    // a place Twiggy doesn't serve: also show real places there (discovery only)
    return dishes.length ? [] : ['clarification'];
  }

  private async previewAndPropose(ctx: TurnContext, user: LeanUser, say: (t: string) => void, intro = "Here's the updated order:") {
    const c: Constraints = ctx.state.constraints ?? {};
    const budget = c.budget ?? (ctx.state.budgetWaived ? undefined : user.defaultBudget);
    const preview = await runTool(ctx, 'preview_order', this.previewArgs(c, budget));
    if (!preview.ok) {
      say(`I couldn't preview the order: ${preview.error?.message}`);
      return [];
    }
    if (!preview.data.ok) {
      ctx.state.pending = null;
      say(`${intro}\n${this.cartLines(ctx, preview.data)}\n⚠️ ${preview.data.violations.map((v: any) => v.message).join('; ')}. Tell me what to change.`);
      return ['clarification'];
    }
    return this.propose(ctx, preview.data, c, budget, say, intro);
  }

  private cartLines(ctx: TurnContext, p: any) {
    return p.items
      .map((i: any) => {
        const d = ctx.state.dishInfo?.[i.dishId];
        const tags = d ? [d.diet === 'veg' ? 'veg' : d.diet, SPICE_LABEL[d.spiceLevel] ?? ''].filter(Boolean).join(', ') : '';
        return `• ${i.quantity} × **${i.name}** — ${fmt(i.lineTotal)}${tags ? ` _(${tags})_` : ''}`;
      })
      .join('\n');
  }

  /** Short proposal. The full bill (items, fees, ETA) is rendered by the UI preview card from the preview_order result. */
  private propose(ctx: TurnContext, p: any, c: Constraints, budget: number | undefined, say: (t: string) => void, intro: string): string[] {
    const s = ctx.state;
    const infos = p.items.map((i: any) => s.dishInfo?.[i.dishId]).filter(Boolean);
    const rating = infos.map((d: any) => d.rating).filter(Boolean);
    const tags: string[] = [];
    if (c.minSpice !== undefined) tags.push('spicy');
    if (c.maxSpice !== undefined) tags.push('mild');
    if (c.dietRequest === 'jain') tags.push('Jain');
    else if (infos.length && infos.every((d: any) => d.diet === 'veg')) tags.push('veg');
    if (c.allergens?.length) tags.push(p.requiresAllergenAcknowledgement ? `${c.allergens.join('/')} not verified` : `${c.allergens.join('/')}-free (verified data)`);
    const store = p.restaurant.restaurantId === 'twiggy_mart';
    const header = `**${p.restaurant.name}**${store ? " _(Twiggy's own catalogue)_" : ''}${p.restaurant.locality ? ` · ${p.restaurant.locality}` : ''}${rating.length ? ` · ★${Math.max(...rating)}` : ''} · ~${p.etaMinutes} min`;
    const total = `Total **${fmt(p.pricing.total)}** incl. taxes & fees${budget !== undefined ? ` (budget ${fmt(budget)})` : ''}.`;
    const parts = [`${intro}\n${header}\n${this.cartLines(ctx, p)}\n${total}${tags.length ? ` ${tags.join(', ').replace(/^./, (x) => x.toUpperCase())}.` : ''}`];
    const awaiting = ['confirmation'];
    if (p.requiresAllergenAcknowledgement) {
      const al = [...new Set(p.unverifiedAllergenDishes.flatMap((u: any) => u.allergens))].join(', ');
      parts.push(`⚠️ **${al}: not verified.** The menu doesn't confirm ${al === 'peanuts' ? 'it is peanut-free' : `it is free of ${al}`} (unknown is not treated as safe). To order anyway, reply **"I understand the allergen risk, yes"**; or ask me to find something else.`);
      awaiting.push('allergen_acknowledgement');
    }
    if (p.requiresHighValueConfirmation) {
      parts.push(`💰 Above ${fmt(p.highValueThreshold)} — I'll ask you to confirm twice.`);
      awaiting.push('high_value_confirmation');
    }
    parts.push(p.requiresAllergenAcknowledgement ? 'Reply **"yes, I understand"** to order, or ask for changes.' : 'Reply **"yes"** to order, or ask for changes.');
    say(parts.join('\n\n'));
    return awaiting;
  }

  private async confirm(ctx: TurnContext, _user: LeanUser, parsed: ParsedMessage, say: (t: string) => void): Promise<string[]> {
    const s = ctx.state;
    const pending = s.pending;
    if (!pending) {
      say("Nothing is waiting for confirmation. What would you like to eat?");
      return ['clarification'];
    }
    const args: Record<string, unknown> = { confirmationId: pending.confirmationId };
    if (pending.requiresHighValue) {
      const asked = s.highValueAsked;
      if (asked?.confirmationId === pending.confirmationId && asked.turn < s.turn) args.highValueConfirmed = true;
      else {
        s.highValueAsked = { confirmationId: pending.confirmationId, turn: s.turn };
        say(`This order is **${fmt(pending.total)}** (above ₹${env.HIGH_VALUE_THRESHOLD}). Reply **"yes, confirm"** once more to place it.`);
        return ['high_value_confirmation'];
      }
    }
    if (pending.requiresAllergenAck) {
      const asked = s.allergenAckAsked;
      if (parsed.acknowledgesAllergenRisk || (asked?.confirmationId === pending.confirmationId && asked.turn < s.turn)) args.acknowledgeUnverifiedAllergens = true;
      else {
        s.allergenAckAsked = { confirmationId: pending.confirmationId, turn: s.turn };
        const al = [...new Set((pending.unverified ?? []).flatMap((u: any) => u.allergens))].join(', ');
        say(`Allergen info (${al}) is **not verified** for these dishes. Reply **"yes, I understand"** to place it.`);
        return ['allergen_acknowledgement'];
      }
    }
    const r = await runTool(ctx, 'place_order', args);
    if (r.ok) {
      s.pending = null;
      say(`✅ Order **${r.data.orderId}** placed — ${fmt(r.data.pricing.total)} · status **${String(r.data.status).replace(/_/g, ' ')}** · arriving in ~${r.data.etaMinutes} min. Say "track my order" anytime.`);
      return [];
    }
    const code = r.error?.code;
    if (code === 'CONFIRMATION_EXPIRED' || code === 'CART_MODIFIED' || code === 'CONFIRMATION_INVALID' || code === 'PRICE_CHANGED') {
      s.pending = null;
      say(`The preview changed (${r.error?.code}). Here's the refreshed one:`);
      return this.previewAndPropose(ctx, await loadUser(ctx.userId), say, 'Here is the refreshed order:');
    }
    say(`I couldn't place the order: ${r.error?.message}`);
    return [];
  }

  /** List restaurants (and their best matching dishes) for the active delivery address — nothing is added to the cart. */
  private async browse(ctx: TurnContext, user: LeanUser, parsed: ParsedMessage, say: (t: string) => void): Promise<string[]> {
    const item = parsed.items[0];
    const args: Record<string, unknown> = { limit: 12 };
    if (item?.query) args.query = item.query;
    if (item?.cuisine) args.cuisine = item.cuisine;
    if (parsed.budget !== undefined) args.maxPrice = parsed.budget;
    if (parsed.maxEta !== undefined) args.maxEtaMinutes = parsed.maxEta;
    if (parsed.minSpice !== undefined) args.minSpice = parsed.minSpice;
    if (parsed.maxSpice !== undefined) args.maxSpice = parsed.maxSpice;
    if (parsed.dietRequest === 'veg' || parsed.dietRequest === 'jain') args.dietFilter = 'veg';
    if (parsed.dietRequest === 'jain') args.jainOnly = true;
    if (parsed.allergens.length) args.excludeAllergens = parsed.allergens;
    if (parsed.city) args.city = parsed.city;
    if (parsed.sortByRating) args.sortBy = 'rating';
    const r = await runTool(ctx, 'search_restaurants', args);
    if (!r.ok) {
      if (r.error?.code === 'CITY_REQUIRED') {
        say('Where should I deliver? Add your delivery address (📍 at the top) first.');
        return ['clarification'];
      }
      say(`Search failed: ${r.error?.message}`);
      return [];
    }
    if (!r.data.cityFound && !(r.data.restaurants ?? []).length) {
      return this.noTwiggyHere(ctx, user, parsed.items.map((i) => i.query).filter(Boolean).join(' '), say, r.data.city, (r.data.availableCities ?? []) as string[]);
    }
    // Prefer dishes whose NAME matches (a search hit on the menu-section name alone, e.g. "Rice And Biryani", is weaker).
    const named = (d: any) => (item?.query ? tokenHits(d.name, item.query) > 0 : true);
    const ranked = (r.data.restaurants as any[]).map((x) => ({ ...x, matchingDishes: [...x.matchingDishes.filter(named), ...x.matchingDishes.filter((d: any) => !named(d))], named: x.matchingDishes.some(named) }));
    ranked.sort((a, b) => Number(b.named) - Number(a.named));
    const list = ranked.slice(0, 5);
    if (!list.length) {
      say(`Nothing in ${r.data.city} matches that. Try a wider budget or another dish.`);
      return ['clarification'];
    }
    ctx.state.list = { kind: 'restaurants', items: list.map((x) => ({ restaurantId: x.restaurantId, name: x.name, dishes: x.matchingDishes.slice(0, 3) })) };
    addResults(ctx, 'restaurants', `Twiggy restaurants · ${r.data.city}`, list.map(restaurantCard));
    const lines = list.map((x, i) => `${i + 1}. **${x.name}**${x.restaurantId === 'twiggy_mart' ? " _(Twiggy's own catalogue)_" : ''} · ${x.locality || r.data.city} · ${x.rating != null ? `★${x.rating}` : 'Not rated'} · ~${x.etaMinutes} min — ${x.matchingDishes.slice(0, 2).map((d: any) => `${d.name} ${fmt(d.price)}`).join(', ')}`);
    say(`${parsed.sortByRating ? 'Top-rated' : 'Restaurants'} in ${r.data.city}${r.data.deliverable === false ? ' (browse only — not your delivery city)' : ''}:\n${lines.join('\n')}\n\nSay **"menu of the 2nd"** or **"order the first one"**.`);
    return [];
  }

  /** Show a restaurant's menu: from the last list (by position), by name, or the cart's restaurant. */
  private async showMenu(ctx: TurnContext, cart: any, parsed: ParsedMessage, say: (t: string) => void): Promise<string[]> {
    const s = ctx.state;
    let target: { restaurantId: string; name: string } | null = null;
    const rl = s.list?.kind === 'restaurants' ? s.list.items : s.lastRestaurants ?? [];
    if (parsed.pickIndex !== undefined && rl.length) target = rl[parsed.pickIndex < 0 ? rl.length - 1 : parsed.pickIndex] ?? null;
    if (!target && parsed.restaurantName) {
      const n = parsed.restaurantName.toLowerCase();
      target = rl.find((x: any) => x.name.toLowerCase().includes(n)) ?? null;
      if (!target) {
        const r = await runTool(ctx, 'search_restaurants', { query: parsed.restaurantName, limit: 5 });
        target = r.ok ? (r.data.restaurants as any[]).find((x) => x.name.toLowerCase().includes(n)) ?? null : null;
      }
    }
    if (!target && cart.restaurant) target = cart.restaurant;
    if (!target && s.restaurantId && s.restaurantName) target = { restaurantId: s.restaurantId, name: s.restaurantName };
    if (!target) {
      say('Which restaurant? Ask me to **show restaurants** first, or name one.');
      return ['clarification'];
    }
    const m = await runTool(ctx, 'get_menu', { restaurantId: target.restaurantId, limit: 10 });
    if (!m.ok) {
      say(`I couldn't load the menu: ${m.error?.message}`);
      return [];
    }
    const dishes = (m.data.dishes as any[]).slice(0, 10);
    if (!dishes.length) {
      say(`**${target.name}** has no dishes that fit your profile.`);
      return [];
    }
    s.lastRestaurants = rl.length ? rl : [target];
    s.list = { kind: 'dishes', restaurantId: target.restaurantId, items: dishes.map((d) => ({ dishId: d.dishId, name: d.name, price: d.price })) };
    say(`**${target.name}** — menu (fits your diet & allergies):\n${dishes.map((d, i) => `${i + 1}. ${d.name} — ${fmt(d.price)} _(${d.diet}${d.spiceLevel != null ? `, spice ${d.spiceLevel}/3` : ''})_`).join('\n')}${m.data.hiddenForSafety ? `\n_${m.data.hiddenForSafety} dishes hidden for your diet/allergies._` : ''}\n\nSay **"order the 3rd"** to add one.`);
    return [];
  }

  /** "Order the first one" — from the last restaurant or dish list. */
  private async pickFromList(ctx: TurnContext, user: LeanUser, parsed: ParsedMessage, say: (t: string) => void): Promise<string[]> {
    const s = ctx.state;
    const items = s.list?.items ?? [];
    const it = items[(parsed.pickIndex ?? 0) < 0 ? items.length - 1 : parsed.pickIndex ?? 0];
    if (!it) {
      say(`There are only ${items.length} options in the list.`);
      return ['clarification'];
    }
    const dishId = s.list.kind === 'dishes' ? it.dishId : it.dishes?.[0]?.dishId;
    if (!dishId) {
      say('That restaurant has no matching dish. Ask for its menu instead.');
      return ['clarification'];
    }
    const r = await runTool(ctx, 'add_to_cart', { dishId, quantity: parsed.quantity ?? 1, mode: 'increment', replaceCart: true });
    if (!r.ok) {
      say(`I couldn't add it: ${r.error?.message}`);
      return [];
    }
    s.lastDishId = dishId;
    s.list = null;
    return this.previewAndPropose(ctx, user, say);
  }

  /** Swap the last-added dish for a cheaper one from the same restaurant that still fits every constraint. */
  private async cheaper(ctx: TurnContext, user: LeanUser, cart: any, say: (t: string) => void): Promise<string[]> {
    const target = cart.items.find((i: any) => i.dishId === ctx.state.lastDishId) ?? cart.items[cart.items.length - 1];
    const m = await runTool(ctx, 'get_menu', { restaurantId: cart.restaurant.restaurantId, maxPrice: Math.max(0, target.unitPrice - 1), limit: 60 });
    const c: Constraints = ctx.state.constraints ?? {};
    const cands = m.ok ? (m.data.dishes as any[]).filter((d) => d.dishId !== target.dishId && d.price < target.unitPrice && dishAllowedForSession(d, c)) : [];
    const sameKind = (d: any) => (d.cuisines ?? []).some((x: string) => (target.cuisines ?? []).includes(x)) || d.category === target.category;
    // same dish type first ("Veg Biryani" for "Veg Dum Biryani"), then same cuisine/section, then rating
    const words = target.name.toLowerCase().split(/[^a-z]+/).filter((w: string) => w.length > 3 && !['with', 'special', 'combo', 'plate', 'half', 'full'].includes(w));
    const shared = (d: any) => words.filter((w: string) => tokenHits(d.name, w) > 0).length;
    cands.sort((a, b) => shared(b) - shared(a) || Number(sameKind(b)) - Number(sameKind(a)) || (b.rating ?? 0) - (a.rating ?? 0) || b.price - a.price);
    const pick = cands[0];
    if (!pick) {
      say(`**${target.name}** (${fmt(target.unitPrice)}) is already the cheapest suitable option here. Say "another restaurant" to look elsewhere.`);
      return ['clarification'];
    }
    await runTool(ctx, 'add_to_cart', { dishId: target.dishId, quantity: 0, mode: 'set' });
    const add = await runTool(ctx, 'add_to_cart', { dishId: pick.dishId, quantity: target.quantity, mode: 'increment' });
    if (!add.ok) {
      say(`I couldn't swap it: ${add.error?.message}`);
      return [];
    }
    ctx.state.lastDishId = pick.dishId;
    say(shared(pick) ? `Swapped **${target.name}** (${fmt(target.unitPrice)}) for **${pick.name}** (${fmt(pick.price)}).` : `There's no cheaper ${words[words.length - 1] ?? 'version'} at ${cart.restaurant.name}, so I swapped **${target.name}** (${fmt(target.unitPrice)}) for the closest cheaper dish, **${pick.name}** (${fmt(pick.price)}). Say "another restaurant" for more options.`);
    return this.previewAndPropose(ctx, user, say);
  }

  private async changeSpice(ctx: TurnContext, user: LeanUser, cart: any, parsed: ParsedMessage, say: (t: string) => void): Promise<string[]> {
    const less = parsed.intent === 'less_spicy';
    const target = parsed.target ? this.matchCartItem(cart.items, parsed.target) : [...cart.items].sort((a: any, b: any) => (less ? b.spiceLevel - a.spiceLevel : a.spiceLevel - b.spiceLevel))[0];
    if (!target) {
      say(`I couldn't find "${parsed.target}" in your cart.`);
      return ['clarification'];
    }
    const cur = target.spiceLevel ?? 1;
    if (less && cur === 0) {
      say(`**${target.name}** is already not spicy.`);
      return this.previewAndPropose(ctx, user, say);
    }
    const vocab = await foodVocabulary();
    const words = target.name.toLowerCase().split(/[^a-z]+/);
    // "swap / replace the paneer for something less spicy" = replace it with something ELSE (not another paneer dish);
    // "change the paneer to something less spicy" keeps the ingredient
    const swapAway = !!parsed.target && /\b(swap|replace)\b/i.test(ctx.userMessage);
    const avoid = swapAway ? (parsed.target as string).toLowerCase().split(/\s+/).filter((w) => w.length > 2 && !['the', 'my', 'that', 'this'].includes(w)) : [];
    const main = swapAway ? undefined : parsed.target?.split(/\s+/).find((w: string) => vocab.has(w)) ?? words.find((w: string) => MAIN_INGREDIENTS.includes(w)) ?? words.find((w: string) => w.length > 3 && vocab.has(w));
    const c: Constraints = ctx.state.constraints ?? {};
    const spiceArgs = less ? { maxSpice: cur - 1 } : { minSpice: Math.min(3, cur + 1) };
    const restaurantId = cart.restaurant.restaurantId;
    const tries: Array<Record<string, unknown>> = [];
    if (main) tries.push({ restaurantId, query: main, ...spiceArgs, limit: 40 });
    if (target.cuisines?.[0]) tries.push({ restaurantId, cuisine: target.cuisines[0], ...spiceArgs, limit: 40 });
    if (swapAway) tries.push({ restaurantId, ...spiceArgs, limit: 60 }); // anything on the menu that fits
    // a main dish is swapped for another main dish — not a bread, drink, dessert or side
    const SIDE = /\b(naan|roti|paratha|kulcha|bread|raita|salad|papad|chutney|drinks?|beverages?|juice|lassi|soda|shake|desserts?|sweets?|ice cream|sides?|add[- ]?ons?|extras?|rice)\b/i;
    const targetIsSide = SIDE.test(`${target.name} ${target.category ?? ''}`);
    const isSide = (d: any) => SIDE.test(`${d.name} ${d.category ?? ''}`);
    const NOT_A_MEAL = /\b(ice ?creams?|desserts?|sweets?|mithai|cakes?|pastr(y|ies)|shakes?|juices?|beverages?|drinks?|kulfi|falooda|anjeer|chocolates?|cookies?|brownies?|sundae|scoops?|payasam|kheer|halwa|ladoo|laddu|jamun|\d+\s*(ml|gm?s?|kg))\b/i;
    const notAMeal = (d: any) => isSide(d) || NOT_A_MEAL.test(`${d.name} ${d.category ?? ''}`);
    let pick: any = null;
    for (const args of tries) {
      const m = await runTool(ctx, 'get_menu', args);
      if (!m.ok) continue;
      const relaxed = { ...c, minSpice: less ? undefined : c.minSpice, maxSpice: less ? c.maxSpice : undefined };
      const cands = (m.data.dishes as any[]).filter((d) => d.dishId !== target.dishId && dishAllowedForSession(d, relaxed) && !avoid.some((w) => tokenHits(d.name, w) > 0));
      const similarity = (d: any) =>
        scoreDish(d, { query: main ?? '', quantity: 1 }, relaxed) + (d.diet === target.diet ? 2 : 0) + tokenHits(d.name, target.name.toLowerCase().replace(/[^a-z ]/g, ' ')) * 0.7 - Math.abs(d.price - target.unitPrice) / 400 - (!targetIsSide && SIDE.test(`${d.name} ${d.category ?? ''}`) ? 4 : 0) + (d.category && d.category === target.category ? 1.5 : 0);
      cands.sort((a, b) => similarity(b) - similarity(a));
      // a main dish is replaced by a main dish; a side/sweet is kept only as a last resort (and checked below)
      const best = targetIsSide ? cands[0] : cands.find((d) => !notAMeal(d)) ?? cands[0];
      if (best) {
        pick = best;
        if (targetIsSide || !notAMeal(best)) break;
      }
    }
    // only a side is left here (e.g. a bread for a curry): look for a proper dish at another Twiggy restaurant instead
    let moved: { restaurantId: string; name: string } | null = null;
    if ((!pick || (!targetIsSide && notAMeal(pick))) && cart.items.length === 1) {
      const c2: Constraints = { ...(ctx.state.constraints ?? {}), minSpice: less ? undefined : ctx.state.constraints?.minSpice, maxSpice: less ? ctx.state.constraints?.maxSpice : undefined };
      // the whole order (taxes + fees included) must still fit the budget
      const cap = this.perItemCap(c2.budget ?? user.defaultBudget, target.quantity);
      const base: Record<string, unknown> = { ...spiceArgs, excludeRestaurantIds: [restaurantId], limit: 6, ...(target.diet === 'veg' || c2.dietRequest === 'veg' ? { dietFilter: 'veg' } : {}), ...(cap !== undefined ? { maxPrice: cap } : {}) };
      // same cuisine first (a curry for a curry), then any proper kitchen
      const mainCuisine = (target.cuisines ?? []).find((x: string) => !NON_MAIN.has(x));
      let r = mainCuisine ? await runTool(ctx, 'search_restaurants', { ...base, cuisine: mainCuisine }) : null;
      if (!r?.ok || !(r.data.restaurants as any[]).some((x) => x.kind !== 'store')) r = await runTool(ctx, 'search_restaurants', base);
      const isMeal = (d: any) => !notAMeal(d) && !(d.cuisines ?? []).every((x: string) => NON_MAIN.has(x));
      const kitchens = r.ok ? (r.data.restaurants as any[]).filter((x) => x.kind !== 'store' && (x.cuisines ?? []).some((cu: string) => !NON_MAIN.has(cu))) : [];
      for (const rest of kitchens) {
        const m = await runTool(ctx, 'get_menu', { restaurantId: rest.restaurantId, ...spiceArgs, limit: 60 });
        const alt = (m.ok ? (m.data.dishes as any[]) : []).filter((d) => isMeal(d) && dishAllowedForSession(d, c2) && !avoid.some((w) => tokenHits(d.name, w) > 0) && (cap === undefined || d.price <= cap)).sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))[0];
        if (alt) {
          pick = alt;
          moved = { restaurantId: rest.restaurantId, name: rest.name };
          break;
        }
      }
    }
    if (!pick || (!targetIsSide && !moved && notAMeal(pick))) {
      // never swap a main dish for a sweet, drink or side: say so and leave the cart as it is
      const what = `${less ? 'milder' : 'spicier'} main dish${avoid.length ? ` without ${avoid.join(' ')}` : ''}`;
      say(`I couldn't find a ${what} ${less && cur <= 1 ? `(**${target.name}** is already mild)` : ''} at **${cart.restaurant.name}** or other Twiggy restaurants nearby, so your cart is unchanged. Try "something cheaper", "show more options", or name a dish.`.replace(/\s+\(/, ' (').replace(/\s{2,}/g, ' '));
      return this.previewAndPropose(ctx, user, say);
    }
    if (moved) {
      const add = await runTool(ctx, 'add_to_cart', { dishId: pick.dishId, quantity: target.quantity, mode: 'set', replaceCart: true });
      if (!add.ok) {
        say(`I couldn't swap it: ${add.error?.message}`);
        return [];
      }
      ctx.state.dishInfo[pick.dishId] = pick;
      ctx.state.lastDishId = pick.dishId;
      ctx.state.restaurantId = moved.restaurantId;
      if (less && ctx.state.constraints?.minSpice !== undefined) delete ctx.state.constraints.minSpice;
      say(`${cart.restaurant.name} has no ${less ? 'milder' : 'spicier'} main dish${avoid.length ? ` without ${avoid.join(' ')}` : ''}, so I picked **${pick.name}** (${SPICE_LABEL[pick.spiceLevel]}) from **${moved.name}** instead — your cart now has only this.`);
      return this.previewAndPropose(ctx, user, say);
    }
    await runTool(ctx, 'add_to_cart', { dishId: target.dishId, quantity: 0, mode: 'set' });
    const add = await runTool(ctx, 'add_to_cart', { dishId: pick.dishId, quantity: target.quantity, mode: 'increment' });
    if (!add.ok) {
      say(`I couldn't swap it: ${add.error?.message}`);
      return [];
    }
    ctx.state.dishInfo[pick.dishId] = pick;
    ctx.state.lastDishId = pick.dishId;
    if (less && ctx.state.constraints?.minSpice !== undefined) delete ctx.state.constraints.minSpice;
    say(`Swapped **${target.name}** (${SPICE_LABEL[cur]}) for **${pick.name}** (${SPICE_LABEL[pick.spiceLevel]}).`);
    return this.previewAndPropose(ctx, user, say);
  }

  private async addItems(ctx: TurnContext, user: LeanUser, cart: any, parsed: ParsedMessage, say: (t: string) => void): Promise<string[]> {
    if (!parsed.items.length) {
      say('What should I add?');
      return ['clarification'];
    }
    const c: Constraints = ctx.state.constraints ?? {};
    for (const item of parsed.items) {
      const args: Record<string, unknown> = { restaurantId: cart.restaurant.restaurantId, limit: 40 };
      if (item.query) args.query = item.query;
      if (item.cuisine) args.cuisine = item.cuisine;
      const m = await runTool(ctx, 'get_menu', args);
      let cands = m.ok ? (m.data.dishes as any[]).filter((d) => dishAllowedForSession(d, { ...c, minSpice: undefined })) : [];
      if (item.query) cands = matchQuery(cands, item.query);
      cands.sort((a, b) => scoreDish(b, item, c) - scoreDish(a, item, c));
      if (!cands.length) {
        say(`${cart.restaurant.name} has no suitable "${item.query || item.cuisine}". Say "another restaurant" to look elsewhere.`);
        continue;
      }
      const add = await runTool(ctx, 'add_to_cart', { dishId: cands[0].dishId, quantity: item.quantity, mode: 'increment' });
      if (add.ok) {
        ctx.state.dishInfo[cands[0].dishId] = cands[0];
        ctx.state.lastDishId = cands[0].dishId;
        ctx.state.items.push(item);
        say(`Added ${item.quantity} × **${cands[0].name}**.`);
      } else say(`Couldn't add ${cands[0].name}: ${add.error?.message}`);
    }
    return this.previewAndPropose(ctx, user, say);
  }

  /** "Keep everything under ₹X": swap expensive items for cheaper alternatives, else rebuild. */
  private async fitBudget(ctx: TurnContext, user: LeanUser, say: (t: string) => void): Promise<string[]> {
    const c: Constraints = ctx.state.constraints;
    const budget = c.budget!;
    let preview = await runTool(ctx, 'preview_order', this.previewArgs(c, budget));
    for (let attempt = 0; attempt < 4 && preview.ok && !preview.data.ok && preview.data.violations.some((v: any) => v.code === 'BUDGET_EXCEEDED'); attempt++) {
      const over = preview.data.pricing.total - budget;
      const lines = [...preview.data.items].sort((a: any, b: any) => b.lineTotal - a.lineTotal);
      let swapped = false;
      for (const line of lines) {
        if (line.quantity > 1) {
          // first try reducing quantity of multi-quantity lines
          const reduceBy = Math.min(line.quantity - 1, Math.ceil(over / line.unitPrice));
          await runTool(ctx, 'add_to_cart', { dishId: line.dishId, quantity: line.quantity - reduceBy, mode: 'set' });
          say(`Reduced **${line.name}** to ${line.quantity - reduceBy}.`);
          swapped = true;
          break;
        }
        const info = ctx.state.dishInfo?.[line.dishId];
        const words = line.name.toLowerCase().split(/[^a-z]+/);
        const main = words.find((w: string) => MAIN_INGREDIENTS.includes(w));
        const m = await runTool(ctx, 'get_menu', { restaurantId: preview.data.restaurant.restaurantId, ...(main ? { query: main } : info?.cuisines?.[0] ? { cuisine: info.cuisines[0] } : {}), maxPrice: Math.max(1, Math.floor(line.unitPrice - over / (1 + env.GST_RATE))), limit: 40 });
        const cands = m.ok ? (m.data.dishes as any[]).filter((d) => d.dishId !== line.dishId && dishAllowedForSession(d, c)) : [];
        cands.sort((a, b) => scoreDish(b, { query: main ?? '', quantity: 1 }, c) - scoreDish(a, { query: main ?? '', quantity: 1 }, c));
        if (cands.length) {
          await runTool(ctx, 'add_to_cart', { dishId: line.dishId, quantity: 0, mode: 'set' });
          await runTool(ctx, 'add_to_cart', { dishId: cands[0].dishId, quantity: line.quantity, mode: 'increment' });
          ctx.state.dishInfo[cands[0].dishId] = cands[0];
          say(`Swapped **${line.name}** for the cheaper **${cands[0].name}**.`);
          swapped = true;
          break;
        }
      }
      if (!swapped) break;
      preview = await runTool(ctx, 'preview_order', this.previewArgs(c, budget));
    }
    if (preview.ok && preview.data.ok) return this.propose(ctx, preview.data, c, budget, say, `Everything now fits within ${fmt(budget)}:`);
    if (ctx.state.items?.length) {
      say(`Can't fit under ${fmt(budget)} here — searching again.`);
      return this.buildOrder(ctx, user, c, ctx.state.items, [], say);
    }
    say(`I couldn't fit the order under ${fmt(budget)}. Try removing an item.`);
    return ['clarification'];
  }

  private estimateUsage(ctx: TurnContext, text: string): Usage {
    // What an LLM-driven turn of the same shape would roughly consume (chars/4 heuristic).
    const SYSTEM_PROMPT_CHARS = 3200;
    const TOOL_SCHEMA_CHARS = 9000;
    const historyChars = ctx.history.reduce((n, m) => n + m.content.length, 0) + ctx.userMessage.length;
    const toolChars = ctx.trace.reduce((n, t) => n + Math.min(t.resultChars, 12000) + JSON.stringify(t.args).length, 0);
    const steps = ctx.trace.length + 1;
    const inputTokens = Math.round(((SYSTEM_PROMPT_CHARS + TOOL_SCHEMA_CHARS + historyChars) * steps + toolChars * Math.max(1, steps / 2)) / 4);
    const outputTokens = Math.round((text.length + ctx.trace.reduce((n, t) => n + JSON.stringify(t.args).length + 40, 0)) / 4);
    const costUsd = (inputTokens * env.GEMINI_PRICE_INPUT_PER_MTOK + outputTokens * env.GEMINI_PRICE_OUTPUT_PER_MTOK) / 1e6;
    return { inputTokens, outputTokens, estimated: true, costUsd: Math.round(costUsd * 1e6) / 1e6 };
  }
}
