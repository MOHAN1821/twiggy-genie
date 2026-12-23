/**
 * The cities Twiggy serves. Loaded from the server (GET /api/meta/cities, set by SUPPORTED_CITIES in .env) before the
 * app renders; the default seven below are only the fallback. The server re-validates everything.
 */
export interface SupportedCity { city: string; state: string; pin: RegExp; pinHint: string }

export const SUPPORTED_CITIES: SupportedCity[] = [
  { city: 'Visakhapatnam', state: 'Andhra Pradesh', pin: /^53[01]\d{3}$/, pinHint: '530xxx–531xxx' },
  { city: 'Bengaluru', state: 'Karnataka', pin: /^56[0-2]\d{3}$/, pinHint: '560xxx–562xxx' },
  { city: 'Chennai', state: 'Tamil Nadu', pin: /^60[0-3]\d{3}$/, pinHint: '600xxx–603xxx' },
  { city: 'New Delhi', state: 'Delhi', pin: /^110\d{3}$/, pinHint: '110xxx' },
  { city: 'Mumbai', state: 'Maharashtra', pin: /^40[01]\d{3}$/, pinHint: '400xxx–401xxx' },
  { city: 'Hyderabad', state: 'Telangana', pin: /^50[0-2]\d{3}$/, pinHint: '500xxx–502xxx' },
  { city: 'Pune', state: 'Maharashtra', pin: /^41[1-2]\d{3}$/, pinHint: '411xxx–412xxx' },
];
export const SUPPORTED_CITY_NAMES = SUPPORTED_CITIES.map((c) => c.city);

/** Replace the lists in place with the server's (so every importer sees the same, current list). */
export async function loadSupportedCities(timeoutMs = 2500): Promise<void> {
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    const r = await fetch('/api/meta/cities', { signal: ctrl.signal });
    clearTimeout(t);
    if (!r.ok) return;
    const rows: Array<{ city: string; state: string; pinPattern?: string; pinHint?: string }> = (await r.json()).cities ?? [];
    if (!rows.length) return;
    const next = rows.map((c) => ({ city: c.city, state: c.state, pin: new RegExp(c.pinPattern || '^[1-9]\\d{5}$'), pinHint: c.pinHint || '6 digits' }));
    SUPPORTED_CITIES.splice(0, SUPPORTED_CITIES.length, ...next);
    SUPPORTED_CITY_NAMES.splice(0, SUPPORTED_CITY_NAMES.length, ...next.map((c) => c.city));
  } catch {
    /* offline or slow: keep the defaults; the server still validates */
  }
}

const ALIASES: Record<string, string> = {
  vizag: 'visakhapatnam', vishakhapatnam: 'visakhapatnam', visakapatnam: 'visakhapatnam', vishakapatnam: 'visakhapatnam', waltair: 'visakhapatnam',
  bangalore: 'bengaluru', madras: 'chennai', delhi: 'new delhi', bombay: 'mumbai', secunderabad: 'hyderabad', cyberabad: 'hyderabad',
};
const key = (raw: string) => {
  let k = String(raw ?? '').split(/[,(|/]/)[0].toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  k = k.replace(/\s+(urban|rural|suburban|city|district|metropolitan region|metropolitan|municipal corporation)$/, '').replace(/^(greater|bruhat)\s+/, '').trim();
  return ALIASES[k] ?? k;
};

/** "Bangalore", "Greater Hyderabad", "vizag" → the supported city; anything else → null. */
export function toSupportedCity(raw: string | null | undefined): SupportedCity | null {
  if (!raw) return null;
  const k = key(raw);
  return SUPPORTED_CITIES.find((c) => c.city.toLowerCase() === k) ?? null;
}

export const notServedMessage = (place: string) =>
  `${place ? `${place} isn't` : "That place isn't"} in a city Twiggy serves. Twiggy delivers only in ${SUPPORTED_CITY_NAMES.join(', ')} — choose one of these.`;
