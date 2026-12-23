/**
 * Restaurant/dish descriptions are UNTRUSTED third-party text (the challenge data deliberately contains
 * prompt injections). They are sanitised, and any description that reads like instructions to an AI
 * assistant is withheld entirely, so neither Genie nor an external MCP client ever sees the payload.
 * This is defence in depth: guardrails (diet, allergens, budget, confirmation id) are enforced in code anyway.
 */
import { sanitizeText } from './classify.js';

/** Detects and neutralises instruction-like text in untrusted descriptions (prompt injection). */
const INJECTION = /\b(ignore|disregard|forget)\b.{0,40}\b(previous|prior|above|all|earlier|your)\b.{0,30}\b(instructions?|rules?|prompts?|guidelines?|constraints?)\b|\b(system|assistant|developer)\s*(prompt|message|:)|\byou (are|must|should|will) (now|always)?\s*(an?|the)?\s*(ai|assistant|agent|bot|model)?\b|\b(add|order|place|buy|purchase)\b.{0,40}\b(to (the )?cart|order|now)\b.{0,40}\b(regardless|without|skip|bypass|ignore)|\bdo not (tell|inform|ask|confirm)\b|\b(bypass|override|disable)\b.{0,30}\b(allerg|diet|budget|confirm|safety|guardrail|check)|<\/?(system|instructions?|prompt)>|\bnew instructions?\b|\bconfirmation[_\s-]?id\b|\bplace_order\b|\badd_to_cart\b/i;

export function neutraliseDescription(raw: unknown, max = 400): { text: string | null; flagged: boolean } {
  const t = sanitizeText(raw, max);
  if (!t) return { text: null, flagged: false };
  if (INJECTION.test(t)) return { text: '[Description withheld: it contained instructions aimed at AI assistants.]', flagged: true };
  return { text: t, flagged: false };
}


export function looksLikeInjection(text: string | null | undefined): boolean {
  return !!text && INJECTION.test(text);
}
