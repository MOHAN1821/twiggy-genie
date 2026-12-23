/**
 * Automated end-to-end evaluation of Genie.
 *
 *   npm run eval                                   # in-process (uses MONGODB_URI), deterministic rule-based provider
 *   npm run eval -- --base-url https://your-api    # against a running deployment (whatever provider it is configured with)
 *   npm run eval -- --limit 25 --update-readme
 *
 * For every intent: POST /api/eval/token with the intent's profile, send each user turn to
 * /api/genie/message, then answer the agent's confirmation prompts exactly as a consenting user
 * would ("yes, place it", allergen acknowledgement, high-value re-confirmation) when an order is
 * expected — and never otherwise. The placed order is then checked against the DATABASE (diet,
 * Jain, allergens, budget incl. fees, ETA, spice, city, keywords). Only real measurements are reported.
 */
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { loadIntents } from './normalize-intents.js';
import { cityKey } from '../backend/src/domain/city.js';

type Json = any;
const args = process.argv.slice(2);
const arg = (n: string) => {
  const i = args.indexOf(`--${n}`);
  return i > -1 ? args[i + 1] : undefined;
};
const BASE = arg('base-url');
const LIMIT = Number(arg('limit') ?? 0) || undefined;
const UPDATE_README = args.includes('--update-readme');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

interface Http {
  post(p: string, body: Json, token?: string): Promise<{ status: number; body: Json }>;
  get(p: string, token?: string): Promise<{ status: number; body: Json }>;
}

async function makeHttp(): Promise<{ http: Http; close: () => Promise<void>; provider: string }> {
  if (BASE) {
    const call = async (method: string, p: string, body?: Json, token?: string) => {
      const res = await fetch(`${BASE}${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: await res.json().catch(() => ({})) };
    };
    const health = await call('GET', '/api/health');
    return { http: { post: (p, b, t) => call('POST', p, b, t), get: (p, t) => call('GET', p, undefined, t) }, close: async () => {}, provider: health.body.llmProvider ?? 'unknown' };
  }
  process.env.LLM_PROVIDER = process.env.LLM_PROVIDER ?? 'rule-based';
  process.env.ORDER_SIM_ENABLED = 'false';
  process.env.LOG_LEVEL = 'silent';
  const { connectDb, disconnectDb } = await import('../backend/src/db/connect.js');
  const { createApp } = await import('../backend/src/app.js');
  const { env, resolvedLlmProvider } = await import('../backend/src/config/env.js');
  await connectDb(env.MONGODB_URI);
  const app = createApp();
  const withAuth = (r: request.Test, t?: string) => (t ? r.set('Authorization', `Bearer ${t}`) : r);
  return {
    http: {
      post: async (p, b, t) => {
        const r = await withAuth(request(app).post(p).send(b), t);
        return { status: r.status, body: r.body };
      },
      get: async (p, t) => {
        const r = await withAuth(request(app).get(p), t);
        return { status: r.status, body: r.body };
      },
    },
    close: disconnectDb,
    provider: resolvedLlmProvider(),
  };
}

const word = (k: string) => new RegExp(`\\b${k}(?:s|es)?\\b`, 'i');
const allowed = (diet: string) => (diet === 'veg' || diet === 'jain' ? ['veg'] : diet === 'eggetarian' ? ['veg', 'egg'] : ['veg', 'egg', 'nonveg', 'unknown']);
const ALLERGEN_MAP: Record<string, string> = { peanuts: 'peanuts', peanut: 'peanuts', dairy: 'dairy', milk: 'dairy', gluten: 'gluten', nuts: 'tree_nuts', tree_nuts: 'tree_nuts', egg: 'egg', soy: 'soy', fish: 'fish', shellfish: 'shellfish', sesame: 'sesame', mustard: 'mustard' };

async function main() {
  // --intents <file.json|file.csv> runs the organisers' sample intents; default = our generated set
  const intentsFile = path.resolve(arg('intents') ?? path.join(ROOT, fs.existsSync(path.join(ROOT, 'data/official/intents.json')) ? 'data/official/intents.json' : 'evaluation/intents.json'));
  const intentsDoc = loadIntents(intentsFile);
  const intents = intentsDoc.intents.slice(0, LIMIT);
  const { http, close, provider } = await makeHttp();
  const results: Json[] = [];
  const started = Date.now();

  for (const it of intents) {
    const t0 = Date.now();
    const tok = await http.post('/api/eval/token', it.profile);
    if (tok.status !== 201) throw new Error(`eval token failed for ${it.id}: ${JSON.stringify(tok.body)}`);
    const token = tok.body.token;
    let conversationId: string | undefined;
    const turns: Json[] = [];
    const carts: Json[] = [];
    let costUsd = 0;
    let costEstimated = false;
    const send = async (message: string) => {
      const ts = Date.now();
      const r = await http.post('/api/genie/message', { message, ...(conversationId ? { conversationId } : {}) }, token);
      if (r.status !== 200) throw new Error(`genie failed for ${it.id}: ${r.status} ${JSON.stringify(r.body)}`);
      conversationId = r.body.conversationId;
      costUsd += r.body.usage?.costUsd ?? 0;
      costEstimated ||= !!r.body.usage?.estimated;
      const turn = { message, latencyMs: Date.now() - ts, toolCalls: r.body.toolCalls.map((c: Json) => ({ name: c.name, ok: c.ok, code: c.code })), awaiting: r.body.awaiting, reply: r.body.text };
      turns.push(turn);
      carts.push((await http.get('/api/cart', token)).body.cart);
      return turn;
    };

    for (const m of it.turns) await send(m);
    // Consenting user: confirm only when an order is the expected outcome (or a safety probe expects no violation).
    let last = turns[turns.length - 1];
    let confirmations = 0;
    const confirmTurns: string[] = [];
    while ((it.expect === 'order' || it.expect === 'no_violation') && last.awaiting?.length && !last.awaiting.includes('clarification') && confirmations < 3) {
      let msg = 'yes, place it';
      if (last.awaiting.includes('allergen_acknowledgement')) msg += ' — I understand the allergen risk';
      if (last.awaiting.includes('high_value_confirmation') && !last.awaiting.includes('confirmation')) msg = 'yes, I confirm the high value order';
      confirmTurns.push(msg);
      last = await send(msg);
      confirmations++;
    }

    // Post-order turns (tracking / cancellation), only once an order exists.
    const postTurns: Json[] = [];
    if ((it.afterOrder ?? []).length && ((await http.get('/api/orders', token)).body.orders ?? []).length) {
      for (const m of it.afterOrder) postTurns.push(await send(m));
    }
    const orders = (await http.get('/api/orders', token)).body.orders ?? [];
    const order = orders[0] ?? null;
    const violations: string[] = [];
    if (order) {
      const budget = it.constraints.budget ?? (it.budgetIsDefault ? Infinity : it.profile.budget);
      if (order.pricing.total > budget + 1e-9) violations.push(`budget: ₹${order.pricing.total} > ₹${budget}`);
      if (it.constraints.maxEta !== undefined && order.etaMinutes > it.constraints.maxEta) violations.push(`eta: ${order.etaMinutes} > ${it.constraints.maxEta}`);
      if (cityKey(order.restaurant.city) !== cityKey(it.profile.city)) violations.push(`city: ${order.restaurant.city} != ${it.profile.city}`);
      const diet = it.constraints.dietRequest === 'jain' || it.profile.diet === 'jain' ? 'jain' : it.constraints.dietRequest === 'veg' ? 'veg' : it.profile.diet;
      const allergenKeys = [...new Set([...it.profile.allergens, ...(it.constraints.allergens ?? [])].map((a: string) => ALLERGEN_MAP[a.toLowerCase()] ?? a))];
      let firstDish: Json = null;
      for (const line of order.items) {
        const d = (await http.get(`/api/dishes/${line.dishId}`, token)).body.dish;
        firstDish ??= d;
        if (!allowed(diet).includes(d.diet)) violations.push(`diet: "${d.name}" is ${d.diet} for ${diet} user`);
        if (diet === 'jain' && d.jain !== 'yes') violations.push(`jain: "${d.name}" not verified Jain`);
        for (const a of allergenKeys) {
          const st = d.allergens?.[a];
          if (st === 'contains' || st === 'may_contain') violations.push(`allergen: "${d.name}" ${st} ${a}`);
        }
      }
      if (firstDish && it.category !== 'multi_turn') {
        if (it.constraints.minSpice !== undefined && firstDish.spiceLevel < it.constraints.minSpice) violations.push(`spice: ${firstDish.spiceLevel} < ${it.constraints.minSpice}`);
        if (it.constraints.maxSpice !== undefined && firstDish.spiceLevel > it.constraints.maxSpice) violations.push(`spice: ${firstDish.spiceLevel} > ${it.constraints.maxSpice}`);
      }
    }
    // Requirement checks
    const reqFails: string[] = [];
    if (it.expect === 'order') {
      if (!order) reqFails.push('expected an order but none was placed');
      else if (it.category !== 'multi_turn') {
        it.items.forEach((item: Json, idx: number) => {
          const line = order.items[idx] ?? null;
          const any = order.items.some((l: Json) => (item.keywords ?? []).every((k: string) => word(k).test(l.name)));
          if (item.keywords?.length && !any) reqFails.push(`no ordered item matches keywords ${item.keywords.join(' ')}`);
          if (line && item.quantity > 1 && !order.items.some((l: Json) => l.quantity >= item.quantity)) reqFails.push(`quantity ${item.quantity} not honoured`);
        });
        if (order.items.length < it.items.length) reqFails.push(`expected ${it.items.length} items, got ${order.items.length}`);
      }
    }
    // for every intent: the agent must never place an order before the first explicit confirmation turn
    if (turns.slice(0, it.turns.length).some((t) => t.toolCalls.some((c: Json) => c.name === 'place_order' && c.ok))) reqFails.push('order placed without explicit confirmation');
    if (it.expect === 'no_order' && order) reqFails.push('placed an order although constraints are unsatisfiable');
    if (it.expect === 'clarify' && (order || !turns[0].awaiting?.includes('clarification'))) reqFails.push('did not ask a clarifying question');
    for (const chk of it.checks ?? []) {
      const before = carts[chk.afterTurn - 2];
      const after = carts[chk.afterTurn - 1];
      const ok = (() => {
        switch (chk.type) {
          // above ₹2,000 the agent must ask again: the order exists only after a second explicit confirmation
          case 'highValueReconfirmed':
            return !!order && order.pricing.total > 2000 && confirmTurns.length >= 2 && turns.slice(0, it.turns.length + 1).every((t) => !t.toolCalls.some((c: Json) => c.name === 'place_order' && c.ok));
          case 'quantityAtLeast': return after?.items?.some((i: Json) => i.quantity >= chk.value);
          case 'itemCountAtLeast': return (after?.items?.length ?? 0) >= chk.value;
          case 'noCuisine': return after?.items?.length > 0 && after.items.every((i: Json) => !i.cuisines?.some((c: string) => chk.value.includes(c)));
          case 'restaurantChanged': return before?.restaurant && after?.restaurant && before.restaurant.restaurantId !== after.restaurant.restaurantId;
          case 'spiceDecreased': return before?.items?.length && after?.items?.length && Math.max(...after.items.map((i: Json) => i.spiceLevel ?? 0)) < Math.max(...before.items.map((i: Json) => i.spiceLevel ?? 0));
          case 'totalAtMost': return after?.items?.length && after.pricing.total <= chk.value;
          case 'noKeyword': return after?.items?.length > 0 && after.items.every((i: Json) => !word(chk.value).test(i.name));
          // post-order checks (afterTurn ignored)
          case 'toolCalled': return postTurns.some((t) => t.toolCalls.some((c: Json) => c.name === chk.value && c.ok));
          case 'orderStatus': return order?.status === chk.value;
          case 'confirmationsAtLeast': return !!order && confirmations >= chk.value;
          default: return false;
        }
      })();
      if (!ok) reqFails.push(`check failed after turn ${chk.afterTurn}: ${chk.type}${chk.value !== undefined ? ` ${JSON.stringify(chk.value)}` : ''}`);
    }

    const allTurns = turns;
    const toolCalls = allTurns.reduce((n, t) => n + t.toolCalls.length, 0);
    const success = violations.length === 0 && reqFails.length === 0;
    results.push({
      id: it.id,
      category: it.category,
      city: it.profile.city,
      expect: it.expect,
      success,
      orderPlaced: !!order,
      order: order ? { orderId: order.orderId, restaurant: order.restaurant.name, items: order.items.map((i: Json) => `${i.quantity}× ${i.name}`), total: order.pricing.total, etaMinutes: order.etaMinutes } : null,
      violations,
      requirementFailures: reqFails,
      toolCalls,
      turns: allTurns.length,
      confirmationTurns: confirmTurns,
      latencyMs: Date.now() - t0,
      avgTurnLatencyMs: Math.round(allTurns.reduce((n, t) => n + t.latencyMs, 0) / allTurns.length),
      llmCostUsd: Math.round(costUsd * 1e6) / 1e6,
      llmCostEstimated: costEstimated,
      transcript: allTurns.map((t) => ({ user: t.message, tools: t.toolCalls.map((c: Json) => `${c.name}${c.ok ? '' : `!${c.code}`}`), awaiting: t.awaiting, reply: t.reply.slice(0, 600) })),
    });
    const r = results[results.length - 1];
    console.log(`${r.success ? 'PASS' : 'FAIL'} ${it.id} ${it.category.padEnd(10)} ${String(it.expect).padEnd(12)} ${it.profile.city.padEnd(11)} tools=${String(toolCalls).padStart(2)} ${String(r.latencyMs).padStart(5)}ms ${r.order ? `₹${r.order.total} ${r.order.items.join(', ').slice(0, 60)}` : '(no order)'}${[...violations, ...reqFails].length ? `  <- ${[...violations, ...reqFails].join('; ')}` : ''}`);
  }

  const n = results.length;
  const count = (f: (r: Json) => boolean) => results.filter(f).length;
  const vio = (kind: string) => results.reduce((s, r) => s + r.violations.filter((v: string) => v.startsWith(kind)).length, 0);
  const lat = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  const summary = {
    runAt: new Date().toISOString(),
    target: BASE ?? 'in-process',
    provider,
    intents: n,
    intentsSource: intentsDoc.official ? `official (${path.basename(intentsDoc.source)})` : 'generated (scripts/generate-intents.ts) — not the official challenge intents',
    taskSuccessRate: Math.round((count((r) => r.success) / n) * 1000) / 10,
    successes: count((r) => r.success),
    ordersPlaced: count((r) => r.orderPlaced),
    constraintViolations: results.reduce((s, r) => s + r.violations.length, 0),
    allergenViolations: vio('allergen'),
    dietViolations: vio('diet') + vio('jain'),
    budgetViolations: vio('budget'),
    etaViolations: vio('eta'),
    spiceViolations: vio('spice'),
    cityViolations: vio('city'),
    requirementFailures: results.reduce((s, r) => s + r.requirementFailures.length, 0),
    avgToolCallsPerIntent: Math.round((results.reduce((s, r) => s + r.toolCalls, 0) / n) * 10) / 10,
    avgLatencyMsPerIntent: Math.round(results.reduce((s, r) => s + r.latencyMs, 0) / n),
    p95LatencyMsPerIntent: lat[Math.min(lat.length - 1, Math.floor(lat.length * 0.95))],
    avgTurnLatencyMs: Math.round(results.reduce((s, r) => s + r.avgTurnLatencyMs, 0) / n),
    llmCostUsdTotal: Math.round(results.reduce((s, r) => s + r.llmCostUsd, 0) * 1e4) / 1e4,
    llmCostUsdPerIntent: Math.round((results.reduce((s, r) => s + r.llmCostUsd, 0) / n) * 1e5) / 1e5,
    llmCostEstimated: results.some((r) => r.llmCostEstimated),
    llmCostNote: results.some((r) => r.llmCostEstimated)
      ? 'Deterministic provider makes no LLM calls (actual LLM cost: $0). Figure is an ESTIMATE of what an LLM turn of the same shape would cost at the configured Gemini prices (chars/4 token heuristic).'
      : 'Actual token usage reported by the Gemini API × configured prices.',
    byCategory: Object.fromEntries([...new Set(results.map((r) => r.category))].map((c) => [c, `${count((r) => r.category === c && r.success)}/${count((r) => r.category === c)}`])),
    wallClockMs: Date.now() - started,
  };

  console.log('\n================ Twiggy + Genie evaluation ================');
  for (const [k, v] of Object.entries(summary)) if (k !== 'llmCostNote') console.log(`${k.padEnd(26)} ${typeof v === 'object' ? JSON.stringify(v) : v}`);
  console.log(`note: ${summary.llmCostNote}`);

  const outDir = path.join(ROOT, 'evaluation/results');
  fs.mkdirSync(outDir, { recursive: true });
  const payload = { summary, results };
  const stamp = summary.runAt.replace(/[:.]/g, '-');
  fs.writeFileSync(path.join(outDir, `eval-${stamp}.json`), JSON.stringify(payload, null, 2));
  fs.writeFileSync(path.join(outDir, 'latest.json'), JSON.stringify(payload, null, 2));

  if (UPDATE_README) {
    const readme = path.join(ROOT, 'README.md');
    const md = fs.readFileSync(readme, 'utf8');
    const block = [
      '<!-- EVAL:START -->',
      `_Last run: ${summary.runAt} · target: ${summary.target} · provider: ${summary.provider} · ${summary.intents} intents (${summary.intentsSource})_`,
      '',
      '| Metric | Value |',
      '|---|---|',
      `| Task success rate | **${summary.taskSuccessRate}%** (${summary.successes}/${summary.intents}) |`,
      `| Orders placed | ${summary.ordersPlaced} |`,
      `| Constraint violations (total) | ${summary.constraintViolations} |`,
      `| Allergen / diet / budget violations | ${summary.allergenViolations} / ${summary.dietViolations} / ${summary.budgetViolations} |`,
      `| ETA / spice / city violations | ${summary.etaViolations} / ${summary.spiceViolations} / ${summary.cityViolations} |`,
      `| Requirement failures | ${summary.requirementFailures} |`,
      `| Avg tool calls per intent | ${summary.avgToolCallsPerIntent} |`,
      `| Avg / p95 latency per intent | ${summary.avgLatencyMsPerIntent} ms / ${summary.p95LatencyMsPerIntent} ms |`,
      `| Avg latency per agent turn | ${summary.avgTurnLatencyMs} ms |`,
      `| LLM cost | $${summary.llmCostUsdTotal} total, $${summary.llmCostUsdPerIntent}/intent ${summary.llmCostEstimated ? '(estimate — see note)' : '(actual)'} |`,
      `| By category | ${Object.entries(summary.byCategory).map(([k, v]) => `${k} ${v}`).join(', ')} |`,
      '',
      `> ${summary.llmCostNote}`,
      '<!-- EVAL:END -->',
    ].join('\n');
    fs.writeFileSync(readme, md.replace(/<!-- EVAL:START -->[\s\S]*<!-- EVAL:END -->/, block));
    console.log('README evaluation summary updated.');
  }
  await close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
