import { env } from '../config/env.js';
import type { Diet } from '../models/User.js';
import { ALLERGEN_KEYS, normalizeAllergen, type AllergenKey, type AllergenStatus, type DietClass, type JainStatus } from './classify.js';

/**
 * Backend safety policy. This is the single source of truth for diet and allergen
 * safety — it is enforced in search, menu, add_to_cart, preview_order AND place_order,
 * regardless of what any LLM decides.
 */
export interface DishSafetyInput {
  name: string;
  diet: DietClass | string;
  jain: JainStatus | string;
  allergens: Partial<Record<AllergenKey, AllergenStatus | string>> | null | undefined;
  /** raw allergen/ingredient words from an authoritative source (official dataset) — used for allergens we don't model */
  allergenTags?: string[] | null;
  /** 'official' = the dataset states the full allergen list, so an unlisted allergen is verified absent */
  allergenSource?: string | null;
}
export interface UserSafetyProfile {
  diet: Diet | string;
  allergens: string[];
}
export type Verdict = 'safe' | 'unverified' | 'blocked';
export interface SafetyResult {
  verdict: Verdict;
  reasons: string[];
  /** allergens whose presence could not be established (status unknown) */
  unverifiedAllergens: string[];
}

/** Which dish diet classes each user diet may eat. 'unknown' only for non-veg eaters. */
export function allowedDishDiets(diet: string): DietClass[] {
  switch (diet) {
    case 'veg':
    case 'jain':
      return ['veg'];
    case 'eggetarian':
      return ['veg', 'egg'];
    default:
      return ['veg', 'egg', 'nonveg', 'unknown'];
  }
}

export function splitAllergens(raw: string[]): { modeled: AllergenKey[]; unmodeled: string[] } {
  const modeled = new Set<AllergenKey>();
  const unmodeled: string[] = [];
  for (const a of raw ?? []) {
    const k = normalizeAllergen(a);
    if (k) modeled.add(k);
    else if (a.trim()) unmodeled.push(a.trim().toLowerCase());
  }
  return { modeled: [...modeled], unmodeled };
}

export function evaluateDishSafety(user: UserSafetyProfile, dish: DishSafetyInput): SafetyResult {
  const reasons: string[] = [];
  const unverified: string[] = [];

  // ---- diet (fail closed) ----
  const allowed = allowedDishDiets(user.diet);
  if (!allowed.includes(dish.diet as DietClass)) {
    reasons.push(dish.diet === 'unknown' ? `diet of "${dish.name}" cannot be verified (user is ${user.diet})` : `"${dish.name}" is ${dish.diet}; user is ${user.diet}`);
  }
  if (user.diet === 'jain' && dish.jain !== 'yes') {
    reasons.push(dish.jain === 'no' ? `"${dish.name}" contains ingredients Jain diets exclude (or is not vegetarian)` : `"${dish.name}" is not verified Jain (no onion/garlic/root vegetables)`);
  }

  // ---- allergens ----
  const { modeled, unmodeled } = splitAllergens(user.allergens);
  for (const key of modeled) {
    const status = (dish.allergens?.[key] ?? 'unknown') as AllergenStatus;
    if (status === 'contains') reasons.push(`"${dish.name}" contains ${key}`);
    else if (status === 'may_contain') reasons.push(`"${dish.name}" may contain ${key}`);
    else if (status !== 'free') unverified.push(key);
  }
  const tags = (dish.allergenTags ?? []).map((t) => t.toLowerCase());
  for (const raw of unmodeled) {
    const stem = raw.replace(/s$/, '');
    if (dish.name.toLowerCase().includes(stem) || tags.some((t) => t.includes(stem))) reasons.push(`"${dish.name}" contains or mentions ${raw}`);
    else if (dish.allergenSource !== 'official') unverified.push(raw);
  }

  if (reasons.length) return { verdict: 'blocked', reasons, unverifiedAllergens: unverified };
  if (unverified.length) {
    if (env.ALLERGEN_UNKNOWN_POLICY === 'strict') {
      return { verdict: 'blocked', reasons: [`allergen information for ${unverified.join(', ')} is not available for "${dish.name}" (strict policy)`], unverifiedAllergens: unverified };
    }
    return { verdict: 'unverified', reasons: [], unverifiedAllergens: unverified };
  }
  return { verdict: 'safe', reasons: [], unverifiedAllergens: [] };
}

/** Mongo filter fragment that pre-excludes dishes the user can never eat (search/menu efficiency). */
export function dishSafetyMongoFilter(user: UserSafetyProfile): Record<string, unknown> {
  const filter: Record<string, unknown> = { diet: { $in: allowedDishDiets(user.diet) } };
  if (user.diet === 'jain') filter.jain = 'yes';
  const { modeled } = splitAllergens(user.allergens);
  for (const key of modeled) {
    filter[`allergens.${key}`] = env.ALLERGEN_UNKNOWN_POLICY === 'strict' ? { $nin: ['contains', 'may_contain', 'unknown'] } : { $nin: ['contains', 'may_contain'] };
  }
  return filter;
}

export { ALLERGEN_KEYS };
