/**
 * Shared agent runtime: event stream types, the traced tool runner used by every LLM provider,
 * and Genie's deterministic order-placement gate.
 */
import { OrderConfirmation } from '../models/OrderConfirmation.js';
import { executeTool, type ToolResult } from '../../../mcp-server/src/tools.js';

export type AgentEvent =
  | { type: 'meta'; conversationId: string; provider: string }
  | { type: 'tool_call'; id: string; name: string; args: unknown }
  | { type: 'tool_result'; id: string; name: string; ok: boolean; ms: number; summary: string; error?: { code: string; message: string } }
  | { type: 'text'; delta: string }
  | { type: 'cart'; cart: unknown }
  | { type: 'preview'; preview: unknown }
  | { type: 'order'; order: unknown }
  | { type: 'profile' }
  | { type: 'results'; kind: ResultKind; title: string; items: ResultCard[] }
  | { type: 'done'; message: string; toolCalls: number; usage: Usage; awaiting: string[] }
  | { type: 'error'; message: string };

/** Interactive cards built ONLY from real tool output (search_food_catalog, search_restaurants, get_menu). */
export type ResultCard = Record<string, unknown>;
/** Twiggy dishes and Twiggy partner restaurants — the only kinds of result Genie shows (no external places). */
export type ResultKind = 'dishes' | 'restaurants';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  estimated: boolean;
  costUsd: number;
}

export interface AgentState {
  turn: number;
  [k: string]: any;
}

export interface TurnContext {
  userId: string;
  conversationId: string;
  userMessage: string;
  turnStartedAt: Date;
  state: AgentState;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  emit: (e: AgentEvent) => void;
  trace: Array<{ name: string; args: unknown; ok: boolean; ms: number; code?: string; resultChars: number }>;
  /** cards shown under this turn's reply (persisted with the message) */
  results?: Array<{ kind: ResultKind; title: string; items: ResultCard[] }>;
}

export interface Provider {
  name: string;
  runTurn(ctx: TurnContext): Promise<{ text: string; usage: Usage; awaiting: string[] }>;
}

const AFFIRM = /\b(yes|yeah|yep|yup|confirm(ed)?|place (it|the order|my order|order)|go ahead|proceed|order it|do it|sure|ok(ay)?|haan|theek hai|thik hai|book it|हाँ|हां|ठीक है|ऑर्डर करो|ऑर्डर कर दो|sounds good|perfect|looks good)\b/i;
const NEGATIVE_START = /^\s*(no|nope|nah|cancel|stop|wait|don'?t|not now|not yet|hold on)\b/i;
const ACK = /\b(understand|understood|acknowledge[ds]?|accept|aware|fine with|ok with|okay with)\b/i;

export function isExplicitConfirmation(msg: string): boolean {
  if (/\b(nahi|nahin|mat|vaddu|vaddhu|ledu|kaadu)\b|నహీ|వద్దు|కాదు/i.test(msg)) return false; // any negation blocks a confirmation
  if (/(हाँ|हां|ठीक है|ऑर्डर करो|ऑर्डर कर दो)/.test(msg) && !/नहीं|मत/.test(msg)) return true;
  // Telugu script + romanised Hindi/Telugu ("haan ji", "kar do", "avunu", "sare")
  if (/(అవును|సరే|ఆర్డర్ చెయ్యి|ఆర్డర్ చేయండి)/.test(msg) && !/వద్దు|కాదు/.test(msg)) return true;
  if (/\b(haa+n?|han ji|haan ji|ji haan|kar do|kardo|order kar do|theek|thik|avunu|sare|sari|cheyyi|cheyandi)\b/i.test(msg) && !/\b(nahi|nahin|mat|vaddu|ledu|kaadu|no)\b/i.test(msg)) return true;
  return AFFIRM.test(msg) && !NEGATIVE_START.test(msg);
}

function summarize(name: string, r: ToolResult): string {
  if (!r.ok) return `${r.error?.code}: ${r.error?.message}`;
  const d = r.data;
  switch (name) {
    case 'search_restaurants':
      return d.cityFound ? `${d.restaurants.length} restaurant(s) in ${d.city}, ${d.totalMatchingDishes} matching dishes` : d.message;
    case 'get_menu':
      return `${d.dishes.length}/${d.totalDishes} dishes from ${d.restaurant.name} (${d.hiddenForSafety} hidden for safety)`;
    case 'add_to_cart':
    case 'view_cart':
      return `${d.itemCount} item(s), total ₹${d.pricing.total}`;
    case 'preview_order':
      return d.ok ? `Total ₹${d.pricing.total}, ETA ${d.etaMinutes} min, confirmation ${d.confirmationId}` : `Not orderable: ${d.violations.map((v: any) => v.code).join(', ')}`;
    case 'place_order':
    case 'track_order':
    case 'cancel_order':
      return `${d.orderId}: ${d.status}`;
    default:
      return 'ok';
  }
}

let callSeq = 0;

/**
 * Run a tool on behalf of the user with tracing. place_order is additionally gated here so that
 * NO provider (LLM or rule-based) can place an order unless:
 *   1. the confirmation was created in an EARLIER turn (the user has seen the preview), and
 *   2. the user's CURRENT message is an explicit confirmation, and
 *   3. for >₹2000 orders, the high-value question was asked in an earlier turn, and
 *   4. allergen acknowledgement comes from the user's own words.
 */
/** Read-only catalogue tools: identical calls within one turn are answered from a per-turn memo (no extra DB work). */
const MEMO_TOOLS = new Set(['search_restaurants', 'get_menu', 'search_food_catalog']);
const turnMemo = new WeakMap<TurnContext, Map<string, Promise<ToolResult>>>();

export async function runTool(ctx: TurnContext, name: string, args: any): Promise<ToolResult> {
  if (MEMO_TOOLS.has(name)) {
    let memo = turnMemo.get(ctx);
    if (!memo) turnMemo.set(ctx, (memo = new Map()));
    const key = `${name}:${JSON.stringify(args ?? {})}`;
    const hit = memo.get(key);
    if (hit) return hit;
    const p = runToolUncached(ctx, name, args);
    memo.set(key, p);
    return p;
  }
  if (name === 'add_to_cart' || name === 'update_cart' || name === 'place_order' || name === 'cancel_order') turnMemo.delete(ctx); // be safe after writes
  return runToolUncached(ctx, name, args);
}

async function runToolUncached(ctx: TurnContext, name: string, args: any): Promise<ToolResult> {
  const id = `call_${++callSeq}`;
  ctx.emit({ type: 'tool_call', id, name, args });
  const started = Date.now();
  let result: ToolResult;
  const gate = name === 'place_order' ? await placeOrderGate(ctx, args) : null;
  if (gate) result = gate;
  else {
    try {
      result = await executeTool(name, args, { userId: ctx.userId, channel: 'genie' });
    } catch (e) {
      result = { ok: false, error: { code: 'INTERNAL_ERROR', message: (e as Error).message } };
    }
  }
  const ms = Date.now() - started;
  ctx.trace.push({ name, args, ok: result.ok, ms, code: result.error?.code, resultChars: JSON.stringify(result.data ?? result.error ?? {}).length });
  ctx.emit({ type: 'tool_result', id, name, ok: result.ok, ms, summary: summarize(name, result), error: result.error ? { code: result.error.code, message: result.error.message } : undefined });
  if (result.ok) {
    if (name === 'add_to_cart' || name === 'update_cart' || name === 'view_cart') ctx.emit({ type: 'cart', cart: result.data });
    if (name === 'search_food_catalog' && result.data.dishes?.length) addResults(ctx, 'dishes', `${result.data.total} match${result.data.total === 1 ? '' : 'es'}${args?.q ? ` for "${args.q}"` : ''} · ${result.data.city}`, result.data.dishes.slice(0, 8).map(dishCard));
    if (name === 'preview_order') {
      ctx.emit({ type: 'preview', preview: result.data });
      if (result.data.ok) {
        ctx.state.pending = {
          confirmationId: result.data.confirmationId,
          total: result.data.pricing.total,
          requiresHighValue: result.data.requiresHighValueConfirmation,
          requiresAllergenAck: result.data.requiresAllergenAcknowledgement,
          unverified: result.data.unverifiedAllergenDishes,
          turn: ctx.state.turn,
        };
      } else ctx.state.pending = null;
    }
    if (name === 'place_order' || name === 'track_order' || name === 'cancel_order') {
      ctx.emit({ type: 'order', order: result.data });
      if (name === 'place_order') {
        ctx.state.pending = null;
        ctx.state.lastOrderId = result.data.orderId;
      }
    }
  } else if (name === 'place_order' && result.error?.code === 'HIGH_VALUE_CONFIRMATION_REQUIRED' && args?.confirmationId) {
    ctx.state.highValueAsked = { confirmationId: args.confirmationId, turn: ctx.state.turn };
  }
  return result;
}

async function placeOrderGate(ctx: TurnContext, args: any): Promise<ToolResult | null> {
  const conf = args?.confirmationId ? await OrderConfirmation.findOne({ confirmationId: String(args.confirmationId), userId: ctx.userId }).lean() : null;
  if (!conf) return null; // let the service produce the precise error
  if (conf.createdAt && conf.createdAt.getTime() >= ctx.turnStartedAt.getTime()) {
    return { ok: false, error: { code: 'USER_CONFIRMATION_REQUIRED', message: 'The order preview was created in this turn. Show the preview to the user and wait for their explicit confirmation before placing the order.' } };
  }
  if (!isExplicitConfirmation(ctx.userMessage)) {
    return { ok: false, error: { code: 'USER_CONFIRMATION_REQUIRED', message: "The user's latest message is not an explicit confirmation. Ask them to confirm the previewed order." } };
  }
  if (args.highValueConfirmed && conf.requiresHighValueConfirmation) {
    const asked = ctx.state.highValueAsked;
    if (!asked || asked.confirmationId !== conf.confirmationId || asked.turn >= ctx.state.turn) {
      ctx.state.highValueAsked = { confirmationId: conf.confirmationId, turn: ctx.state.turn };
      return {
        ok: false,
        error: { code: 'HIGH_VALUE_CONFIRMATION_REQUIRED', message: `Total ₹${(conf.pricing as any).total} exceeds ₹2000. Ask the user for a separate explicit confirmation of this amount first.` },
      };
    }
  }
  if (args.acknowledgeUnverifiedAllergens && conf.requiresAllergenAcknowledgement) {
    const askedTurn = ctx.state.pending?.confirmationId === conf.confirmationId ? ctx.state.pending.turn : -1;
    const ackNow = ACK.test(ctx.userMessage);
    const ackedAfterPrompt = ctx.state.allergenAckAsked?.confirmationId === conf.confirmationId && ctx.state.allergenAckAsked.turn < ctx.state.turn;
    if (!ackNow && !(ackedAfterPrompt && askedTurn >= 0)) {
      ctx.state.allergenAckAsked = { confirmationId: conf.confirmationId, turn: ctx.state.turn };
      return {
        ok: false,
        error: { code: 'ALLERGEN_ACKNOWLEDGEMENT_REQUIRED', message: 'Allergen information is unverified for some items. The user must explicitly acknowledge this (e.g. "I understand the allergen risk").' },
      };
    }
  }
  return null;
}

/** Stream a message to the client in small chunks (keeps UI responsive for long replies). */
export function streamText(ctx: TurnContext, text: string) {
  const parts = text.match(/[\s\S]{1,24}/g) ?? [];
  for (const p of parts) ctx.emit({ type: 'text', delta: p });
}

export const dishCard = (d: any): ResultCard => ({
  dishId: d.dishId, name: d.name, price: d.price, unit: d.unit ?? null, category: d.category, diet: d.diet, spiceLevel: d.spiceLevel,
  rating: d.rating ?? null, etaMinutes: d.etaMinutes ?? null, imageUrl: d.imageUrl ?? null, available: d.available !== false,
  availability: d.availability ?? 'available',
  // allergens relative to the user's profile + allergies stated in this conversation (unknown = not verified, never "safe")
  allergenUnverified: !!d.allergenUnverified || d.safety?.verdict === 'unverified',
  unverifiedAllergens: d.safety?.unverifiedAllergens ?? [], allergenContains: d.allergenDeclarations ?? [], allergenFree: d.allergenFree ?? [],
  allergens: { verdict: d.safety?.verdict ?? null, declared: d.allergenDeclarations ?? [], unverified: d.safety?.unverifiedAllergens ?? [] },
  allergenSource: d.allergenSource ?? null, inCart: !!d.inCart,
  restaurant: d.restaurant ? { restaurantId: d.restaurant.restaurantId, name: d.restaurant.name, kind: d.restaurant.kind ?? 'restaurant' } : null,
});
export function addResults(ctx: TurnContext, kind: ResultKind, title: string, items: ResultCard[]) {
  (ctx.results ??= []).push({ kind, title, items });
  ctx.emit({ type: 'results', kind, title, items });
}

/** A Twiggy partner restaurant from search_restaurants (orderable), with its best matching dishes. */
export const restaurantCard = (r: any): ResultCard => ({
  restaurantId: r.restaurantId, name: r.name, locality: r.locality ?? null, city: r.city, cuisines: (r.cuisines ?? []).slice(0, 3),
  rating: r.rating ?? null, etaMinutes: r.etaMinutes ?? null, distanceKm: r.distanceKm ?? null, isOpen: r.isOpen !== false, kind: r.kind ?? 'restaurant',
  dishes: (r.matchingDishes ?? []).slice(0, 2).map((d: any) => dishCard({ ...d, available: true, restaurant: { restaurantId: r.restaurantId, name: r.name, kind: r.kind ?? 'restaurant' } })),
});
