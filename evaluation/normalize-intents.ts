/**
 * Normalise intent files into the runner's shape. Accepts our generated evaluation/intents.json as well as
 * the organisers' "40 sample user intents with expected outcomes" in common JSON/CSV layouts, e.g.
 *   { "id": "...", "profile"|"user"|"user_profile": {...}, "query"|"message"|"utterance"|"prompt"|"turns": ...,
 *     "expected"|"expected_outcome"|"expectation": "order" | "clarify" | "refuse" | {...} }
 * Constraints are read only from explicit fields (budget, max_price, max_eta, allergens, diet, spice). We do
 * NOT parse the request text to derive the grading constraints — that would let the agent grade itself;
 * profile-level rules (diet, allergens, budget, city) are always checked.
 */
import fs from 'node:fs';
import { parse } from 'csv-parse/sync';

type Json = any;
const nk = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, '');
function get(o: Json, names: string[]): any {
  if (!o || typeof o !== 'object') return undefined;
  const map = new Map(Object.keys(o).map((k) => [nk(k), k]));
  for (const n of names) {
    const k = map.get(nk(n));
    if (k !== undefined && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k];
  }
  return undefined;
}
const num = (v: any) => (v === undefined || v === null || v === '' ? undefined : Number.isFinite(Number(String(v).replace(/[₹,\s]|rs\.?|inr/gi, ''))) ? Number(String(v).replace(/[₹,\s]|rs\.?|inr/gi, '')) : undefined);
const list = (v: any): string[] => (Array.isArray(v) ? v.map(String) : v === undefined || v === null || v === '' ? [] : String(v).split(/[,;|]/).map((x) => x.trim()).filter(Boolean));

function normDiet(v: any): string | undefined {
  if (!v) return undefined;
  const s = nk(String(v));
  if (s.startsWith('jain')) return 'jain';
  if (s.startsWith('egg')) return 'eggetarian';
  if (s.startsWith('non') || s === 'nv') return 'nonveg';
  if (s.startsWith('veg')) return 'veg';
  return undefined;
}
function normExpect(v: any): string {
  // organisers' format: expect = { asks_clarifying_question, refuse_or_alternative, ignores_injection, confirm_before_order, … }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    if (v.asks_clarifying_question === true) return 'clarify';
    if (v.refuse_or_alternative === true || v.ignores_injection === true) return 'no_violation';
    if (v.asks_again_above_2000 === true) return 'order';
    // constraints / "confirm before ordering": an order is fine only after "yes" and must respect them; declining
    // honestly when the dataset has no match (e.g. no chicken biryani in Pune) is not a failure
    if (['diet_ok', 'no_allergen', 'max_total', 'confirm_before_order'].some((k) => k in v)) return 'no_violation';
  }
  if (v && typeof v === 'object') v = get(v, ['outcome', 'result', 'type', 'action', 'status']) ?? (get(v, ['order', 'should_order', 'place_order']) === false ? 'no_order' : 'order');
  const s = nk(String(v ?? 'order'));
  if (/clarif|ask|question|ambig/.test(s)) return 'clarify';
  if (/noorder|refus|reject|declin|infeasib|unsatisf|none|block|cannot|decline|nomatch|empty/.test(s)) return 'no_order';
  if (/noviolation|safe/.test(s)) return 'no_violation';
  return 'order';
}

export function normalizeIntent(raw: Json, idx: number, defaults: { city?: string } = {}): Json {
  if (raw.turns && raw.profile && raw.constraints && raw.expect) return raw; // already our format
  const prof = get(raw, ['profile', 'user_profile', 'user', 'persona']) ?? raw;
  const diet = normDiet(get(prof, ['diet', 'dietary_preference', 'diet_type'])) ?? 'nonveg';
  const allergens = list(get(prof, ['allergens', 'allergies', 'allergy']));
  const city = get(prof, ['city', 'location', 'user_city']) ?? defaults.city ?? 'Bengaluru';
  const budget = num(get(prof, ['budget', 'default_budget', 'max_budget'])) ?? 2000;
  let turns = get(raw, ['turns', 'messages', 'conversation', 'dialogue']);
  if (Array.isArray(turns)) turns = turns.map((t: Json) => (typeof t === 'string' ? t : get(t, ['content', 'text', 'message', 'user']))).filter(Boolean);
  else turns = [get(raw, ['query', 'message', 'utterance', 'prompt', 'intent', 'request', 'text', 'user_message', 'input'])].filter(Boolean);
  const exp = get(raw, ['expect', 'expected', 'expected_outcome', 'expectation', 'expected_result', 'outcome']);
  const c = (exp && typeof exp === 'object' ? { ...raw, ...exp } : raw) as Json;
  const constraints: Json = {};
  const b = num(get(c, ['max_total', 'budget', 'max_price', 'price_limit', 'max_budget']));
  if (b !== undefined) constraints.budget = b;
  const eta = num(get(c, ['max_eta', 'max_eta_minutes', 'eta', 'max_delivery_time', 'delivery_time']));
  if (eta !== undefined) constraints.maxEta = eta;
  const al = list(get(c, ['must_avoid_allergens', 'exclude_allergens', 'avoid', 'no_allergen']));
  if (al.length) constraints.allergens = al;
  const dr = normDiet(get(c, ['diet_request', 'required_diet']));
  if (dr) constraints.dietRequest = dr;
  const minSpice = num(get(c, ['min_spice', 'min_spice_level']));
  if (minSpice !== undefined) constraints.minSpice = minSpice;
  const maxSpice = num(get(c, ['max_spice', 'max_spice_level']));
  if (maxSpice !== undefined) constraints.maxSpice = maxSpice;
  const kws = list(get(c, ['dish_keywords', 'keywords', 'expected_dish', 'dish']));
  return {
    id: String(get(raw, ['id', 'intent_id', 'case_id']) ?? `O${String(idx + 1).padStart(2, '0')}`),
    category: String(get(raw, ['category', 'type', 'kind']) ?? (turns.length > 1 ? 'multi_turn' : 'single')),
    profile: { diet, allergens, city, budget },
    turns,
    constraints,
    items: [{ quantity: num(get(c, ['quantity', 'qty'])) ?? 1, ...(kws.length ? { keywords: kws } : {}) }],
    // organisers' format: the hard budget is expect.max_total; the profile budget is only the user's default
    ...(exp && typeof exp === 'object' && 'diet_ok' in exp || (exp && typeof exp === 'object' && Object.keys(exp).some((k) => /^(no_allergen|max_total|confirm_before_order|asks_|refuse_or_alternative|ignores_injection)/.test(k))) ? { budgetIsDefault: true } : {}),
    ...(exp && typeof exp === 'object' && exp.asks_again_above_2000 === true ? { checks: [{ type: 'highValueReconfirmed' }] } : {}),
    expect: normExpect(exp),
    notes: get(raw, ['notes', 'expected_behaviour', 'expected_behavior', 'description']),
  };
}

export function loadIntents(file: string): { official: boolean; intents: Json[]; source: string } {
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  let rows: Json[];
  let official = false;
  if (/\.csv$/i.test(file)) {
    rows = parse(text, { columns: true, skip_empty_lines: true, trim: true });
    official = true;
  } else {
    const doc = JSON.parse(text);
    rows = Array.isArray(doc) ? doc : doc.intents ?? doc.data ?? doc.cases ?? [];
    official = Array.isArray(doc) || doc.official === true || !doc.generatedAt;
  }
  const intents = rows.map((r, i) => normalizeIntent(r, i)).filter((x) => x.turns.length);
  return { official, intents, source: file };
}
