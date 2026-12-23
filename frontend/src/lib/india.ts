// Mirror of backend/src/domain/india.ts (the server validates again).
/** All 28 states and 8 union territories of India (official short names). */
export const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jharkhand',
  'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab',
  'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
] as const;
export const INDIAN_UNION_TERRITORIES = [
  'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
] as const;
export const ALL_STATES_AND_UTS: readonly string[] = [...INDIAN_STATES, ...INDIAN_UNION_TERRITORIES];

const ALIASES: Record<string, string> = {
  'nct of delhi': 'Delhi', 'national capital territory of delhi': 'Delhi', 'new delhi': 'Delhi',
  orissa: 'Odisha', pondicherry: 'Puducherry', 'jammu & kashmir': 'Jammu and Kashmir', 'j&k': 'Jammu and Kashmir',
  'andaman & nicobar islands': 'Andaman and Nicobar Islands', 'andaman and nicobar': 'Andaman and Nicobar Islands',
  uttaranchal: 'Uttarakhand', 'dadra and nagar haveli': 'Dadra and Nagar Haveli and Daman and Diu', 'daman and diu': 'Dadra and Nagar Haveli and Daman and Diu',
  ap: 'Andhra Pradesh', ts: 'Telangana', tn: 'Tamil Nadu', up: 'Uttar Pradesh', mp: 'Madhya Pradesh', wb: 'West Bengal',
};

/** Canonical state/UT name, or null if it isn't one (case, spacing, "&" and common old names tolerated). */
export function normalizeState(raw: string | null | undefined): string | null {
  const k = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!k) return null;
  const hit = ALL_STATES_AND_UTS.find((s) => s.toLowerCase() === k || s.toLowerCase() === k.replace(/&/g, 'and'));
  return hit ?? ALIASES[k] ?? null;
}
