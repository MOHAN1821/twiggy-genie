import { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { api, inr } from '../lib/api';

/**
 * Live suggestions under the Discover search box while typing. Same backend search as Genie's search_food_catalog
 * (GET /api/dishes/search). Debounced; an outdated request is aborted; keyboard: ↑ ↓ Enter Esc.
 */
export default function SearchSuggest({ query, onPick, inputFocused }: { query: string; onPick: (text: string) => void; inputFocused: boolean }) {
  const [items, setItems] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [active, setActive] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const ctrl = useRef<AbortController | null>(null);
  const q = query.trim();

  useEffect(() => {
    setDismissed(false);
    setActive(-1);
    ctrl.current?.abort();
    if (q.length < 2) {
      setItems([]);
      setLoading(false);
      return;
    }
    const c = new AbortController();
    ctrl.current = c;
    setLoading(true);
    setError(false);
    const timer = setTimeout(() => {
      api(`/api/dishes/search?q=${encodeURIComponent(q)}&limit=6`, { signal: c.signal })
        .then((r: any) => { if (!c.signal.aborted) setItems(r.dishes ?? []); })
        .catch((e) => { if (!c.signal.aborted && e?.name !== 'AbortError') { setItems([]); setError(true); } })
        .finally(() => { if (!c.signal.aborted) setLoading(false); });
    }, 200);
    return () => { clearTimeout(timer); c.abort(); };
  }, [q]);

  // keyboard navigation from the search input
  useEffect(() => {
    if (!inputFocused) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { setDismissed(true); return; }
      if (dismissed || !items.length) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % items.length); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a <= 0 ? items.length - 1 : a - 1)); }
      else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); onPick(items[active].name); setDismissed(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inputFocused, items, active, dismissed, onPick]);

  if (!inputFocused || dismissed || q.length < 2) return null;
  return (
    <ul role="listbox" aria-label="Suggestions" data-testid="search-suggestions" className="absolute left-0 right-0 top-full z-30 mt-1 max-h-80 overflow-y-auto rounded-xl border border-stone-200 bg-white py-1 shadow-lg">
      {loading && !items.length && <li className="flex items-center gap-2 px-4 py-2.5 text-sm text-stone-500"><Loader2 className="h-4 w-4 animate-spin" /> Searching…</li>}
      {error && <li className="px-4 py-2.5 text-sm text-red-600">Suggestions unavailable — press Search to try again.</li>}
      {!loading && !error && !items.length && <li className="px-4 py-2.5 text-sm text-stone-500">No dish or product matches “{q}”.</li>}
      {items.map((d, i) => {
        const store = d.restaurant?.kind === 'store' || d.restaurant?.restaurantId === 'twiggy_mart';
        return (
          <li key={d.dishId} role="option" aria-selected={i === active}>
            <button type="button" onMouseDown={(e) => { e.preventDefault(); onPick(d.name); setDismissed(true); }} onMouseEnter={() => setActive(i)} className={`flex w-full items-center justify-between gap-3 px-4 py-2 text-left text-sm ${i === active ? 'bg-brand-50' : ''}`}>
              <span className="min-w-0">
                <span className="block truncate font-medium text-stone-900">{d.name}</span>
                <span className="block truncate text-xs text-stone-500">{store ? 'Twiggy Mart' : d.restaurant?.name} · {d.category}{d.available === false ? ' · unavailable' : ''}</span>
              </span>
              <span className="shrink-0 font-semibold text-stone-800">{inr(d.price)}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
