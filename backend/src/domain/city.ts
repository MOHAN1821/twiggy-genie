/**
 * City handling. Cities are NEVER hardcoded in business logic: the set of
 * supported cities is whatever exists in the imported dataset. This file only
 * normalises spelling and well-known alternate names (data, not policy).
 */
const ALIASES: Record<string, string> = {
  bangalore: 'bengaluru',
  bengaluru: 'bengaluru',
  bombay: 'mumbai',
  calcutta: 'kolkata',
  madras: 'chennai',
  delhi: 'new delhi',
  'new delhi': 'new delhi',
  'delhi ncr': 'new delhi',
  gurugram: 'gurgaon',
  trivandrum: 'thiruvananthapuram',
  cochin: 'kochi',
  ernakulam: 'kochi',
  panjim: 'panaji',
  pondicherry: 'puducherry',
  mysore: 'mysuru',
  baroda: 'vadodara',
  poona: 'pune',
  vizag: 'visakhapatnam',
  vishakhapatnam: 'visakhapatnam',
  visakapatnam: 'visakhapatnam',
  vishakapatnam: 'visakhapatnam',
  waltair: 'visakhapatnam',
  secunderabad: 'hyderabad',
  cyberabad: 'hyderabad',
  'navi mumbai': 'navi mumbai',
  benares: 'varanasi',
  banaras: 'varanasi',
  orissa: 'odisha',
  simla: 'shimla',
};

const SUFFIX = /\s+(urban|rural|suburban|city|district|dist|metropolitan region|metropolitan|municipal corporation|corporation|cantonment|nagar nigam)$/;

export function cityKey(raw: string | null | undefined): string {
  // "Bengaluru, Karnataka" / "Hyderabad - Telangana" → take the place before the first separator
  const first = String(raw ?? '').split(/[,(|/]|\s-\s/)[0];
  let k = first
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (let i = 0; i < 2; i++) k = k.replace(SUFFIX, '').trim();
  k = k.replace(/^(greater|bruhat)\s+/, '').replace(/^bengaluru bruhat$/, 'bengaluru').trim();
  return ALIASES[k] ?? k;
}

function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/**
 * Match free-text city input to one of the SERVED cities (from the dataset) tolerating case, spacing,
 * punctuation, state suffixes, alternate names and small typos ("hyderbad"). Returns null when nothing
 * is close enough — we never substitute a different city.
 */
export function matchServedCity<T extends { cityKey: string }>(raw: string | null | undefined, served: T[]): T | null {
  const k = cityKey(raw);
  if (!k) return null;
  const exact = served.find((c) => c.cityKey === k);
  if (exact) return exact;
  const squashed = k.replace(/\s/g, '');
  const sq = served.find((c) => c.cityKey.replace(/\s/g, '') === squashed);
  if (sq) return sq;
  if (k.length < 5) return null;
  const max = k.length >= 8 ? 2 : 1;
  let best: T | null = null;
  let bestD = max + 1;
  for (const c of served) {
    const d = editDistance(squashed, c.cityKey.replace(/\s/g, ''), max);
    if (d < bestD) {
      bestD = d;
      best = c;
    } else if (d === bestD) best = null; // ambiguous → no guess
  }
  return bestD <= max ? best : null;
}

/**
 * City spellings vary across sources ("Bangalore", "bengaluru ", "BENGALURU"). Records are never dropped for
 * that: every record keeps its row, and all spellings that normalise to the same cityKey get one display name
 * (the most frequent original spelling, trimmed and title-cased).
 */
export function canonicaliseCities(restaurants: Array<{ city: string }>, dishes: Array<{ city: string }>) {
  const votes = new Map<string, Map<string, number>>();
  for (const r of restaurants) {
    const k = cityKey(r.city);
    const disp = String(r.city ?? '').trim().replace(/\s+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    const m = votes.get(k) ?? new Map<string, number>();
    m.set(disp, (m.get(disp) ?? 0) + 1);
    votes.set(k, m);
  }
  const canon = new Map([...votes].map(([k, m]) => [k, [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]]));
  let changed = 0;
  for (const x of [...restaurants, ...dishes]) {
    const c = canon.get(cityKey(x.city));
    if (c && c !== x.city) {
      x.city = c;
      changed++;
    }
  }
  return changed;
}

