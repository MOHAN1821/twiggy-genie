import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evalToken, setupDb, teardownDb } from './helpers.js';
import { verifyToken } from '../backend/src/services/authService.js';
import { runGenieTurn } from '../backend/src/agent/genie.js';
import { OpenAICompatProvider, openAiTools } from '../backend/src/agent/openaiCompatProvider.js';
import { env, resolvedLlmProvider } from '../backend/src/config/env.js';

beforeAll(setupDb);
afterAll(teardownDb);

/** A fake OpenAI-compatible API: step 1 asks for search_restaurants, step 2 answers in text. */
function fakeApi(record: any[]) {
  let step = 0;
  return (async (_url: string, init: any) => {
    const body = JSON.parse(init.body);
    record.push({ headers: init.headers, body });
    step++;
    const msg =
      step === 1
        ? { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search_restaurants', arguments: JSON.stringify({ query: 'paneer', limit: 3 }) } }] }
        : { role: 'assistant', content: 'Here are some paneer dishes. Shall I add one?' };
    return new Response(JSON.stringify({ choices: [{ message: msg }], usage: { prompt_tokens: 100, completion_tokens: 20 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
}

describe('tool-calling LLM provider (Groq / OpenRouter) + rule-based fallback', () => {
  it('uses the 8 MCP tools + search_food_catalog and update_cart as OpenAI functions (no external-place tool)', () => {
    expect(openAiTools().map((t) => t.function.name).sort()).toEqual(['add_to_cart', 'cancel_order', 'get_menu', 'place_order', 'preview_order', 'search_restaurants', 'track_order', 'view_cart', 'search_food_catalog', 'update_cart'].sort());
  });

  it('runs tools through runTool (guardrails apply), streams the answer, counts tokens', async () => {
    const t = await evalToken({ diet: 'veg', city: 'Bengaluru', budget: 500 });
    const record: any[] = [];
    (env as any).GROQ_API_KEY = 'gsk_test_not_real';
    try {
      const r = await runGenieTurn(await verifyToken(t), 'something with paneer', { provider: new OpenAICompatProvider('groq', fakeApi(record)) });
      expect(r.provider).toBe('groq');
      expect(r.toolCalls.map((c) => c.name)).toEqual(['search_restaurants']);
      expect(r.toolCalls[0].ok).toBe(true);
      expect(r.text).toMatch(/paneer dishes/);
      expect(r.usage).toMatchObject({ inputTokens: 200, outputTokens: 40 });
      // the tool result sent back to the model only contains veg dishes (server-side guardrail)
      const toolMsg = record[1].body.messages.find((m: any) => m.role === 'tool');
      const result = JSON.parse(toolMsg.content).result;
      for (const rest of result.restaurants) for (const d of rest.matchingDishes) expect(d.diet).toBe('veg');
      expect(record[0].body.messages[0].content).toMatch(/diet=veg/);
      expect(record[0].headers.Authorization).toBe('Bearer gsk_test_not_real');
      expect(JSON.stringify(r)).not.toContain('gsk_test_not_real'); // key never leaks into the reply
    } finally {
      (env as any).GROQ_API_KEY = undefined;
    }
  });

  it('LLM failure → the turn is answered by the rule-based provider (nothing executed twice)', async () => {
    const t = await evalToken({ diet: 'veg', city: 'Bengaluru', budget: 500 });
    (env as any).GROQ_API_KEY = 'gsk_test_not_real';
    try {
      const failing = (async () => new Response('quota exceeded', { status: 429 })) as unknown as typeof fetch;
      const r = await runGenieTurn(await verifyToken(t), 'masala dosa under 300', { provider: new OpenAICompatProvider('groq', failing) });
      expect(r.provider).toBe('rule-based (fallback)');
      expect(r.toolCalls.map((c) => c.name)).toContain('search_restaurants');
      expect(r.text).toMatch(/Dosa/i);
    } finally {
      (env as any).GROQ_API_KEY = undefined;
    }
  });

  it('auto picks the first configured provider: Gemini → Groq → OpenRouter → rule-based', () => {
    const save = { g: env.GEMINI_API_KEY, q: env.GROQ_API_KEY, o: env.OPENROUTER_API_KEY, p: env.LLM_PROVIDER };
    try {
      Object.assign(env as any, { LLM_PROVIDER: 'auto', GEMINI_API_KEY: undefined, GROQ_API_KEY: undefined, OPENROUTER_API_KEY: undefined });
      expect(resolvedLlmProvider()).toBe('rule-based');
      (env as any).OPENROUTER_API_KEY = 'x';
      expect(resolvedLlmProvider()).toBe('openrouter');
      (env as any).GROQ_API_KEY = 'x';
      expect(resolvedLlmProvider()).toBe('groq');
    } finally {
      Object.assign(env as any, { GEMINI_API_KEY: save.g, GROQ_API_KEY: save.q, OPENROUTER_API_KEY: save.o, LLM_PROVIDER: save.p });
    }
  });
});
