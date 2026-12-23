/**
 * Tool-calling provider for OpenAI-compatible chat APIs: Groq and OpenRouter (same request format).
 * Tools are the SAME 8 MCP tools (generated from the same zod schemas). Every call goes through runTool(),
 * so diet/allergen/budget guardrails, confirmation ids and the place_order gate apply exactly as for MCP clients.
 * API keys are read from the environment only and are never logged or returned.
 */
import { z } from 'zod';
import { env } from '../config/env.js';
import { ALL_TOOLS } from '../../../mcp-server/src/tools.js';
import { runTool, type Provider, type TurnContext, type Usage } from './runtime.js';
import { loadUser } from '../services/catalogService.js';
import { SYSTEM_PROMPT, compactForModel } from './geminiProvider.js';

export const OPENAI_COMPAT = {
  groq: { url: 'https://api.groq.com/openai/v1/chat/completions', key: () => env.GROQ_API_KEY, model: () => env.GROQ_MODEL },
  openrouter: { url: 'https://openrouter.ai/api/v1/chat/completions', key: () => env.OPENROUTER_API_KEY, model: () => env.OPENROUTER_MODEL },
} as const;
export type CompatName = keyof typeof OPENAI_COMPAT;

/** JSON Schema for function parameters (OpenAI format), from the MCP tool zod schemas. */
export function openAiTools() {
  return ALL_TOOLS.map((t) => {
    const js = z.toJSONSchema(t.inputSchema as any, { io: 'input' }) as any;
    delete js.$schema;
    return { type: 'function' as const, function: { name: t.name, description: t.description, parameters: js.properties && Object.keys(js.properties).length ? js : { type: 'object', properties: {} } } };
  });
}

interface Msg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

export class OpenAICompatProvider implements Provider {
  name: string;
  constructor(
    private which: CompatName,
    private fetchImpl: typeof fetch = fetch,
  ) {
    this.name = which;
  }

  async runTurn(ctx: TurnContext): Promise<{ text: string; usage: Usage; awaiting: string[] }> {
    const cfg = OPENAI_COMPAT[this.which];
    const apiKey = cfg.key();
    if (!apiKey) throw new Error(`${this.which.toUpperCase()}_API_KEY is not configured`);
    const user = await loadUser(ctx.userId);
    const addr = (user.addresses ?? []).find((a: any) => a.isDefault) ?? user.addresses?.[0];
    const profile = `User profile (enforced by server): diet=${user.diet}; allergens=${(user.allergens ?? []).join(', ') || 'none'}; default budget=₹${user.defaultBudget}; delivery city=${user.city || addr?.city || 'not set'}${addr?.locality ? ` (${addr.locality})` : ''}.`;
    const pendingNote = ctx.state.pending
      ? `Pending preview awaiting user confirmation: confirmationId=${ctx.state.pending.confirmationId}, total=₹${ctx.state.pending.total}, requiresHighValueConfirmation=${ctx.state.pending.requiresHighValue}, requiresAllergenAcknowledgement=${ctx.state.pending.requiresAllergenAck}.`
      : 'No pending preview.';
    const messages: Msg[] = [
      { role: 'system', content: `${SYSTEM_PROMPT}\nThe user may write in English, Hindi, Hinglish or Telugu; reply in the user's language. "Not spicy / teekha nahi / karam vaddu" means maxSpice 1.\n\n${profile}\n${pendingNote}` },
      ...ctx.history.slice(-16).map((m) => ({ role: (m.role === 'user' ? 'user' : 'assistant') as 'user' | 'assistant', content: m.content })),
      { role: 'user', content: ctx.userMessage },
    ];
    const usage: Usage = { inputTokens: 0, outputTokens: 0, estimated: false, costUsd: 0 };
    const tools = openAiTools();
    let finalText = '';
    for (let step = 0; step < env.AGENT_MAX_STEPS; step++) {
      const res = await this.fetchImpl(cfg.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, ...(this.which === 'openrouter' ? { 'X-Title': 'Twiggy Genie' } : {}) },
        body: JSON.stringify({ model: cfg.model(), messages, tools, tool_choice: 'auto', temperature: 0.2, max_tokens: 1500 }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) throw new Error(`${this.which} API error ${res.status}: ${(await res.text()).slice(0, 200)}`);
      const data: any = await res.json();
      usage.inputTokens += data.usage?.prompt_tokens ?? 0;
      usage.outputTokens += data.usage?.completion_tokens ?? 0;
      const msg = data.choices?.[0]?.message ?? {};
      const text: string = msg.content ?? '';
      if (text) {
        finalText += (finalText ? '\n\n' : '') + text;
        ctx.emit({ type: 'text', delta: (finalText === text ? '' : '\n\n') + text });
      }
      const calls: Msg['tool_calls'] = msg.tool_calls ?? [];
      messages.push({ role: 'assistant', content: text || null, ...(calls!.length ? { tool_calls: calls } : {}) });
      if (!calls!.length) break;
      for (const c of calls!) {
        let args: Record<string, unknown> = {};
        try {
          args = c.function.arguments ? JSON.parse(c.function.arguments) : {};
        } catch {
          args = {};
        }
        const r = await runTool(ctx, c.function.name, args);
        messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(r.ok ? { ok: true, result: compactForModel(c.function.name, r.data) } : { ok: false, error: r.error }) });
      }
    }
    usage.costUsd = Math.round(((usage.inputTokens * env.LLM_PRICE_INPUT_PER_MTOK + usage.outputTokens * env.LLM_PRICE_OUTPUT_PER_MTOK) / 1e6) * 1e6) / 1e6;
    const awaiting: string[] = [];
    if (ctx.state.pending) awaiting.push('confirmation');
    if (ctx.state.pending?.requiresAllergenAck) awaiting.push('allergen_acknowledgement');
    if (ctx.state.pending?.requiresHighValue) awaiting.push('high_value_confirmation');
    return { text: finalText.trim() || 'Done.', usage, awaiting };
  }
}
