import type { ZodType } from 'zod';
import { Errors } from '../utils/errors.js';

export function parse<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data);
  if (!r.success) {
    // Human-readable message (custom messages like "Street / road is required" are shown as-is)
    const msgs = [...new Set(r.error.issues.map((i) => (/required|valid|must|at least|at most/i.test(i.message) && !/^Invalid input/.test(i.message) ? i.message : `${i.path.join('.') || 'request'}: ${i.message}`)))];
    throw Errors.validation(msgs.length ? msgs.slice(0, 4).join('; ') : 'Invalid request', { issues: r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
  }
  return r.data;
}

const NUMERIC = new Set(['minPrice', 'maxPrice', 'minRating', 'minSpice', 'maxSpice', 'maxEtaMinutes', 'limit', 'offset']);
const BOOL = new Set(['jainOnly', 'includeClosed', 'includeUnavailable', 'includeNearby', 'vegOnly']);
const LIST = new Set(['excludeAllergens', 'excludeRestaurantIds']);

/** Convert Express query strings into typed values for the shared zod schemas. */
export function coerceQuery(q: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === '') continue;
    const s = Array.isArray(v) ? v.join(',') : String(v);
    if (NUMERIC.has(k)) out[k] = Number(s);
    else if (BOOL.has(k)) out[k] = s === 'true' || s === '1';
    else if (LIST.has(k)) out[k] = s.split(',').map((x) => x.trim()).filter(Boolean);
    else out[k] = s;
  }
  return out;
}
