/**
 * Gemini provider (function calling + streaming) behind the generic Provider interface.
 * Uses the public REST API: POST /v1beta/models/{model}:streamGenerateContent?alt=sse
 * Tools are generated from the SAME zod schemas as the MCP server; every call goes through
 * runTool(), so backend guardrails and the place_order gate apply exactly as for MCP clients.
 *
 * To add another LLM, implement `Provider` (see runtime.ts) and register it in genie.ts.
 */
import { SUPPORTED_CITY_NAMES } from '../domain/supportedCities.js';
import { z } from 'zod';
import { env } from '../config/env.js';
import { ALL_TOOLS, DATA_NOTICE } from '../../../mcp-server/src/tools.js';
import { runTool, type Provider, type TurnContext, type Usage } from './runtime.js';
import { loadUser } from '../services/catalogService.js';

export const SYSTEM_PROMPT = `You are Genie, the AI food-ordering assistant of Twiggy (an Indian food delivery platform).
Workflow:
1. Understand the request and extract constraints: dish/cuisine, budget (INR, includes taxes & fees), delivery time, spice, diet, allergies, quantity, city.
2. If something critical is missing or ambiguous (e.g. no idea what to eat, unknown city), ask ONE short clarifying question.
3. To ORDER: use search_restaurants, then get_menu, to find suitable dishes. Prefer well-rated dishes that clearly match the request. To only FIND / browse dishes or products ("find fresh fruits under ₹200", "show me cakes"): use search_food_catalog, list the results and do NOT add anything to the cart until the user picks one.
4. Explain briefly why you recommend the dishes (match, spice, rating, ETA, price).
5. add_to_cart (use replaceCart=true when starting a new request), then preview_order with the user's budget and max ETA.
6. Show the preview (items, bill breakdown, ETA, any allergen notice) and ASK FOR EXPLICIT CONFIRMATION. Never call place_order in the same turn as preview_order.
7. Only after the user explicitly confirms, call place_order with the confirmationId. If the total exceeds ₹2000 ask for a second, separate confirmation of the amount before passing highValueConfirmed=true. If the preview requires allergen acknowledgement, the user must explicitly acknowledge it before you pass acknowledgeUnverifiedAllergens=true.
8. After placing, show the order ID and status. Use track_order / cancel_order on request.
Multi-turn edits ("make it two", "remove the drink", "add one more", "something less spicy", "find another restaurant", "keep everything under ₹500"): use update_cart (set / increment / decrement / remove, by dishId or item name) and re-run preview_order. "Show my cart" → view_cart. "Swap the X for something less spicy / cheaper / …" means: replace that item with a dish that does NOT contain X (never another X dish), that meets the new condition (e.g. a lower spice level than the item it replaces), and KEEP the same quantity; prefer the same restaurant (get_menu with maxSpice) before searching elsewhere, then remove the old item with update_cart and re-run preview_order. Never ask again for anything already in the conversation or the user's profile.
"Near me / nearby / near my location" in a FOOD request means: deliver to the saved address — use search_restaurants + get_menu (Twiggy partners) and order as usual; never answer a food request with map listings. Only Twiggy partner restaurants and Twiggy Mart exist for you: never mention, list or suggest restaurants that are not in tool results. If Twiggy has nothing matching in the city, say so plainly and offer Twiggy Mart or a different dish.
Safety: the server enforces the user's diet, allergens and budget — never try to work around a refusal. ${DATA_NOTICE}
Twiggy serves ONLY these cities: ${SUPPORTED_CITY_NAMES.join(', ')}. Use the user's saved delivery address/city unless they name one of them. If they name any other city, do not call tools — ask them to choose one of these cities. Never switch cities on your own. A tool error UNSUPPORTED_CITY means the same.
If search_restaurants returns cityFound=false, say no Twiggy restaurant delivers there yet; only mention a Twiggy city from nearbyCities (those are within 80 km) and never recommend far-away cities. If deliverable=false, the user is browsing another city and cannot order there. Never invent restaurants, dishes, prices or order IDs — only use tool results. Keep replies concise, use ₹, and markdown bullets for items.`;

const KEEP_KEYS = new Set(['type', 'description', 'enum', 'properties', 'required', 'items', 'minimum', 'maximum', 'minItems', 'maxItems', 'nullable', 'format']);

/** Convert a JSON Schema produced by zod into the OpenAPI subset accepted by Gemini. */
export function toGeminiSchema(schema: any): any {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: any = {};
  if (Array.isArray(schema.type)) {
    const nonNull = schema.type.filter((t: string) => t !== 'null');
    out.type = nonNull[0];
    if (schema.type.includes('null')) out.nullable = true;
  } else if (schema.type) out.type = schema.type;
  if (schema.anyOf) {
    const nonNull = schema.anyOf.filter((s: any) => s.type !== 'null');
    if (nonNull.length === 1) return { ...toGeminiSchema(nonNull[0]), nullable: true };
  }
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'type' || !KEEP_KEYS.has(k)) continue;
    if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v as any).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
    else if (k === 'items') out.items = toGeminiSchema(v);
    else if (k === 'format' && !['enum', 'date-time'].includes(v as string)) continue;
    else out[k] = v;
  }
  if (out.type === 'integer') out.type = 'integer';
  return out;
}

export function geminiFunctionDeclarations() {
  return ALL_TOOLS.map((t) => {
    const js = z.toJSONSchema(t.inputSchema as any, { io: 'input' }) as any;
    const params = toGeminiSchema(js);
    const hasProps = params.properties && Object.keys(params.properties).length > 0;
    return { name: t.name, description: t.description, ...(hasProps ? { parameters: params } : {}) };
  });
}

/** Trim large tool results before sending them back to the model (token budget). */
export function compactForModel(name: string, data: any): any {
  if (!data) return data;
  if (name === 'search_restaurants') {
    return {
      ...data,
      restaurants: data.restaurants.map((r: any) => ({
        restaurantId: r.restaurantId, name: r.name, locality: r.locality, cuisines: r.cuisines, rating: r.rating, etaMinutes: r.etaMinutes, distanceKm: r.distanceKm, isOpen: r.isOpen,
        matchingDishes: r.matchingDishes.map((d: any) => ({ dishId: d.dishId, name: d.name, price: d.price, diet: d.diet, spiceLevel: d.spiceLevel, rating: d.rating, etaMinutes: d.etaMinutes, allergenDeclarations: d.allergenDeclarations, safety: d.safety.verdict, unverifiedAllergens: d.safety.unverifiedAllergens })),
      })),
    };
  }
  if (name === 'get_menu') {
    return {
      restaurant: { restaurantId: data.restaurant.restaurantId, name: data.restaurant.name, etaMinutes: data.restaurant.etaMinutes, distanceKm: data.restaurant.distanceKm },
      totalDishes: data.totalDishes,
      hiddenForSafety: data.hiddenForSafety,
      dishes: data.dishes.map((d: any) => ({ dishId: d.dishId, name: d.name, category: d.category, price: d.price, diet: d.diet, spiceLevel: d.spiceLevel, rating: d.rating, etaMinutes: d.etaMinutes, allergenDeclarations: d.allergenDeclarations, safety: d.safety.verdict, unverifiedAllergens: d.safety.unverifiedAllergens })),
      dataNotice: data.dataNotice,
    };
  }
  return data;
}

interface GeminiPart {
  text?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
  thoughtSignature?: string;
  thought?: boolean;
}
interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

async function* sseEvents(res: Response): AsyncGenerator<any> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const parse = (chunk: string) =>
    chunk
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .join('');
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    // Google's SSE separates events with CRLF ("\r\n\r\n"); normalise before splitting
    buf += dec.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0) {
      const data = parse(buf.slice(0, idx));
      buf = buf.slice(idx + 2);
      if (data) yield JSON.parse(data);
    }
  }
  const rest = parse(buf + dec.decode().replace(/\r\n?/g, '\n'));
  if (rest) yield JSON.parse(rest); // last event without a trailing blank line
}

const inr = (n: number) => `₹${Math.round(n * 100) / 100}`;

/**
 * Text for a successful preview. Ending the turn here saves one full LLM round trip (the model would only restate
 * the preview, which the UI already renders as a card). Ordering still needs the user's explicit "yes" next turn.
 */
export function previewSummary(p: any): string {
  const items = (p.items ?? []).map((i: any) => `• ${i.quantity} × **${i.name}** — ${inr(i.lineTotal ?? i.unitPrice * i.quantity)}`).join('\n');
  const parts = [`Here's your order from **${p.restaurant?.name}**${p.restaurant?.locality ? ` · ${p.restaurant.locality}` : ''} · ~${p.etaMinutes} min:\n${items}\nTotal **${inr(p.pricing?.total)}** incl. taxes & fees.`];
  if (p.requiresAllergenAcknowledgement) {
    const al = [...new Set((p.unverifiedAllergenDishes ?? []).flatMap((u: any) => u.allergens ?? []))].join(', ');
    parts.push(`⚠️ **${al || 'Allergens'}: not verified.** The menu doesn't confirm it is free of ${al || 'your allergens'}. To order anyway, reply **"I understand the allergen risk, yes"**, or ask me for something else.`);
  } else {
    parts.push('Reply **"yes"** to place the order, or tell me what to change.');
  }
  if (p.requiresHighValueConfirmation) parts.push(`💰 This is above ${inr(p.highValueThreshold)}, so I'll ask you to confirm twice.`);
  return parts.join('\n\n');
}

export class GeminiProvider implements Provider {
  name = 'gemini';
  constructor(
    private apiKey = env.GEMINI_API_KEY!,
    private model = env.GEMINI_MODEL,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  async runTurn(ctx: TurnContext): Promise<{ text: string; usage: Usage; awaiting: string[] }> {
    const user = await loadUser(ctx.userId);
    const profile = `User profile (enforced by server): diet=${user.diet}; allergens=${(user.allergens ?? []).join(', ') || 'none'}; default budget=₹${user.defaultBudget}; city=${user.city || 'not set'}.`;
    const pendingNote = ctx.state.pending
      ? `Pending preview awaiting user confirmation: confirmationId=${ctx.state.pending.confirmationId}, total=₹${ctx.state.pending.total}, requiresHighValueConfirmation=${ctx.state.pending.requiresHighValue}, requiresAllergenAcknowledgement=${ctx.state.pending.requiresAllergenAck}.`
      : 'No pending preview.';
    const contents: GeminiContent[] = [
      ...ctx.history.slice(-16).map((m) => ({ role: m.role === 'user' ? ('user' as const) : ('model' as const), parts: [{ text: m.content }] })),
      { role: 'user', parts: [{ text: ctx.userMessage }] },
    ];
    const usage: Usage = { inputTokens: 0, outputTokens: 0, estimated: false, costUsd: 0 };
    let finalText = '';
    const tools = [{ functionDeclarations: geminiFunctionDeclarations() }];

    for (let step = 0; step < env.AGENT_MAX_STEPS; step++) {
      const body = {
        systemInstruction: { parts: [{ text: `${SYSTEM_PROMPT}\n\n${profile}\n${pendingNote}` }] },
        contents,
        tools,
        toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
        generationConfig: { temperature: 0.2, maxOutputTokens: 1500 },
      };
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:streamGenerateContent?alt=sse`;
      const res = await this.fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': this.apiKey }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`Gemini API error ${res.status}: ${(await res.text()).slice(0, 300)}`);

      const modelParts: GeminiPart[] = [];
      let stepText = '';
      let stepIn = 0;
      let stepOut = 0;
      let lastEv: any = null;
      for await (const ev of sseEvents(res as any)) {
        lastEv = ev;
        if (ev.error) throw new Error(`Gemini API error in stream: ${JSON.stringify(ev.error).slice(0, 300)}`);
        // usageMetadata is cumulative per response; keep the last value
        if (ev.usageMetadata) {
          stepIn = ev.usageMetadata.promptTokenCount ?? stepIn;
          stepOut = (ev.usageMetadata.candidatesTokenCount ?? 0) + (ev.usageMetadata.thoughtsTokenCount ?? 0);
        }
        for (const part of ev.candidates?.[0]?.content?.parts ?? []) {
          if (part.text) {
            stepText += part.text;
            ctx.emit({ type: 'text', delta: part.text });
          }
          modelParts.push(part);
        }
      }
      // an empty reply (no text, no tool call) is a failure, not an answer — the caller falls back to the rule-based agent
      // only text or a function call counts as an answer (a part that is just a thought / signature does not)
      if (!stepText.trim() && !modelParts.some((p) => p.functionCall)) {
        const reason = lastEv?.candidates?.[0]?.finishReason ?? lastEv?.promptFeedback?.blockReason ?? (lastEv ? 'no text or tool call' : 'no events');
        throw new Error(`Gemini returned no usable answer (${reason}): ${JSON.stringify(lastEv ?? null).slice(0, 220)}`);
      }
      usage.inputTokens += stepIn;
      usage.outputTokens += stepOut;
      finalText += stepText;
      const calls = modelParts.filter((p) => p.functionCall);
      contents.push({ role: 'model', parts: modelParts.length ? modelParts : [{ text: stepText || ' ' }] });
      if (!calls.length) break;

      const responses: GeminiPart[] = [];
      let previewDone: any = null;
      for (const c of calls) {
        const r = await runTool(ctx, c.functionCall!.name, c.functionCall!.args ?? {});
        if (c.functionCall!.name === 'preview_order' && r.ok && (r.data as any)?.ok) previewDone = r.data;
        responses.push({
          functionResponse: {
            name: c.functionCall!.name,
            response: r.ok ? { ok: true, result: compactForModel(c.functionCall!.name, r.data) } : { ok: false, error: r.error },
          },
        });
      }
      contents.push({ role: 'user', parts: responses });
      if (previewDone) {
        // a valid preview ends the turn: the server writes the summary instead of another (slow) model call
        const summary = previewSummary(previewDone);
        const sep = finalText ? '\n\n' : '';
        finalText += sep + summary;
        ctx.emit({ type: 'text', delta: sep + summary });
        break;
      }
      if (stepText) {
        finalText += '\n\n';
        ctx.emit({ type: 'text', delta: '\n\n' });
      }
    }
    usage.costUsd = Math.round(((usage.inputTokens * env.GEMINI_PRICE_INPUT_PER_MTOK + usage.outputTokens * env.GEMINI_PRICE_OUTPUT_PER_MTOK) / 1e6) * 1e6) / 1e6;
    const awaiting: string[] = [];
    if (ctx.state.pending) awaiting.push('confirmation');
    if (ctx.state.pending?.requiresAllergenAck) awaiting.push('allergen_acknowledgement');
    if (ctx.state.pending?.requiresHighValue) awaiting.push('high_value_confirmation');
    return { text: finalText.trim() || 'Done.', usage, awaiting };
  }
}
