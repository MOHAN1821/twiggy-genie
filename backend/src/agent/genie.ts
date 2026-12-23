/**
 * Genie orchestrator: loads the conversation, picks the provider, runs one user turn, persists
 * messages + agent state, and streams AgentEvents to the caller.
 */
import { env, resolvedLlmProvider, type LlmProviderName } from '../config/env.js';
import { Conversation } from '../models/Conversation.js';
import { Errors } from '../utils/errors.js';
import { newId } from '../utils/ids.js';
import { logger } from '../utils/logger.js';
import { GeminiProvider } from './geminiProvider.js';
import { OpenAICompatProvider } from './openaiCompatProvider.js';
import { RuleBasedProvider } from './ruleBasedProvider.js';
import { turnScope } from '../services/catalogService.js';
import { getOrCreateCart } from '../services/cartService.js';
import type { AgentEvent, Provider, TurnContext, Usage } from './runtime.js';

export function getProvider(name?: LlmProviderName): Provider {
  const which = name ?? resolvedLlmProvider();
  if (which === 'gemini') {
    if (!env.GEMINI_API_KEY) throw Errors.validation('GEMINI_API_KEY is not configured');
    return new GeminiProvider();
  }
  if (which === 'groq' || which === 'openrouter') return new OpenAICompatProvider(which);
  return new RuleBasedProvider();
}

export interface TurnResult {
  conversationId: string;
  text: string;
  toolCalls: TurnContext['trace'];
  usage: Usage;
  awaiting: string[];
  latencyMs: number;
  provider: string;
  results?: TurnContext['results'];
}

const SWAP_RE = /\b(swap|replace|switch)\s+(?:the |my |that )?[a-z][a-z -]{1,40}?\s+(?:for|with|to)\b/i;

export async function runGenieTurn(
  userId: string,
  message: string,
  opts: { conversationId?: string; emit?: (e: AgentEvent) => void; provider?: Provider } = {},
): Promise<TurnResult> {
  const started = Date.now();
  const emit = opts.emit ?? (() => {});
  let convo = opts.conversationId ? await Conversation.findOne({ conversationId: opts.conversationId, userId }) : null;
  if (opts.conversationId && !convo) throw Errors.notFound('Conversation');
  if (!convo) {
    convo = await Conversation.create({ conversationId: newId('cnv', 9), userId, title: message.slice(0, 60), messages: [], state: { turn: 0 } });
  }
  let provider = opts.provider ?? getProvider();
  // "Swap the paneer for something less spicy": the replacement must not contain the swapped ingredient and must keep
  // the quantity. LLMs were seen picking another paneer dish, so this edit is handled by the deterministic agent
  // (enforced in code, and it answers in well under a second). Every other turn still goes to the LLM.
  if (provider.name !== 'rule-based' && SWAP_RE.test(message) && ((await getOrCreateCart(userId)).items?.length ?? 0) > 0) {
    provider = new RuleBasedProvider();
  }
  emit({ type: 'meta', conversationId: convo.conversationId, provider: provider.name });

  const state = { ...(convo.state ?? {}), turn: ((convo.state as any)?.turn ?? 0) + 1 };
  const ctx: TurnContext = {
    userId,
    conversationId: convo.conversationId,
    userMessage: message,
    turnStartedAt: new Date(),
    state,
    history: (convo.messages ?? []).map((m: any) => ({ role: m.role, content: m.content })),
    emit,
    trace: [],
  };

  let text: string;
  let usage: Usage = { inputTokens: 0, outputTokens: 0, estimated: true, costUsd: 0 };
  let awaiting: string[] = [];
  let usedProvider = provider.name;
  try {
    let r;
    try {
      r = await turnScope(() => provider.runTurn(ctx)); // profile loaded once per turn
    } catch (e) {
      // LLM unavailable (network, quota, bad key) → this turn is answered by the rule-based provider.
      // Only when the LLM made no tool calls yet, so nothing is ever executed twice.
      if (provider.name === 'rule-based' || !env.LLM_FALLBACK_TO_RULES || ctx.trace.length) throw e;
      logger.warn({ provider: provider.name, err: (e as Error).message.slice(0, 160) }, 'LLM failed; falling back to rule-based for this turn');
      usedProvider = 'rule-based (fallback)';
      emit({ type: 'meta', conversationId: convo.conversationId, provider: usedProvider });
      r = await turnScope(() => new RuleBasedProvider().runTurn(ctx));
    }
    text = r.text;
    usage = r.usage;
    awaiting = r.awaiting;
  } catch (e) {
    logger.error({ err: e }, 'genie turn failed');
    text = "Sorry — I hit a problem while working on that. Nothing was ordered. Please try again or rephrase.";
    emit({ type: 'error', message: (e as Error).message });
    emit({ type: 'text', delta: text });
  }

  convo.messages.push({ role: 'user', content: message, createdAt: ctx.turnStartedAt } as any);
  convo.messages.push({ role: 'assistant', content: text, toolCalls: ctx.trace.map((t) => ({ name: t.name, ok: t.ok, ms: t.ms, code: t.code })), meta: { awaiting, provider: usedProvider, ...(ctx.results?.length ? { results: ctx.results } : {}) } } as any);
  convo.state = state;
  convo.markModified('state');
  await convo.save();

  emit({ type: 'done', message: text, toolCalls: ctx.trace.length, usage, awaiting });
  return { conversationId: convo.conversationId, text, toolCalls: ctx.trace, usage, awaiting, latencyMs: Date.now() - started, provider: usedProvider, results: ctx.results };
}
