/** Thin typed API client. All prices/totals come from the server; the UI never computes a payable amount. */
const BASE = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';
const TOKEN_KEY = 'twiggy.token';

export const tokenStore = {
  get: () => localStorage.getItem(TOKEN_KEY),
  set: (t: string) => localStorage.setItem(TOKEN_KEY, t),
  clear: () => localStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; signal?: AbortSignal; token?: string | null } = {}): Promise<T> {
  const token = opts.token !== undefined ? opts.token : tokenStore.get();
  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: opts.signal,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && token) window.dispatchEvent(new Event('twiggy:unauthorized'));
    throw new ApiError(res.status, data?.error?.code ?? 'HTTP_ERROR', data?.error?.message ?? `Request failed (${res.status})`, data?.error?.details);
  }
  return data as T;
}

export const qs = (o: Record<string, unknown>) =>
  new URLSearchParams(
    Object.entries(o)
      .filter(([, v]) => v !== undefined && v !== '' && v !== null && !(Array.isArray(v) && !v.length))
      .map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : String(v)]),
  ).toString();

/** POST and consume a text/event-stream response (fetch-based so we can send the Bearer header). */
export async function streamSse(path: string, body: unknown, onEvent: (type: string, data: any) => void, signal?: AbortSignal) {
  const token = tokenStore.get();
  const res = await fetch(`${BASE}${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data?.error?.code ?? 'HTTP_ERROR', data?.error?.message ?? 'Stream failed');
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let type = 'message';
      const data: string[] = [];
      for (const line of chunk.split('\n')) {
        if (line.startsWith('event:')) type = line.slice(6).trim();
        else if (line.startsWith('data:')) data.push(line.slice(5).trim());
      }
      if (data.length) {
        try {
          onEvent(type, JSON.parse(data.join('\n')));
        } catch {
          /* ignore malformed event */
        }
      }
    }
  }
}

export const inr = (n: number | null | undefined) => (n === null || n === undefined ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
export const DIETS = [
  { value: 'veg', label: 'Vegetarian' },
  { value: 'nonveg', label: 'Non-vegetarian' },
  { value: 'jain', label: 'Jain' },
  { value: 'eggetarian', label: 'Eggetarian' },
];
export const ALLERGENS = ['peanuts', 'tree_nuts', 'dairy', 'gluten', 'egg', 'soy', 'shellfish', 'fish', 'sesame', 'mustard'];
export const SPICE = ['Not spicy', 'Mild', 'Medium', 'Very spicy'];

/**
 * Distance is shown only when computed from real coordinates. The source data has no restaurant
 * coordinates, so most distances are deterministic ESTIMATES used for the ETA formula only — hidden in the UI.
 */
export const distanceLabel = (km: number | null | undefined, method?: string | null) =>
  km == null || !method || method === 'estimated' ? null : method === 'haversine' ? `${km} km (straight line)` : `${km} km from city centre`;
/** ETA = prep time + travel time. Approximate unless travel used real coordinates. */
export const etaLabel = (min: number | null | undefined, method?: string | null) => (min == null ? '—' : `~${min} min${method === 'haversine' ? '' : ' (approx.)'}`);
