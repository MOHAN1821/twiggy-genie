import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Clock, Crosshair, Map as MapIcon, MapPin, Navigation, Plus, Search, ShoppingBasket, SlidersHorizontal, Sparkles, Star, X } from 'lucide-react';
import { useAddToCart } from './Restaurant';
import SearchSuggest from '../components/SearchSuggest';
import { SUPPORTED_CITIES, SUPPORTED_CITY_NAMES } from '../lib/cities';
import { useToast } from '../lib/toast';
import { ErrorBox, Spinner } from '../components/ui';
import MapView, { type MapMarker } from '../components/MapView';
import { ALLERGENS, api, distanceLabel, etaLabel, inr, qs } from '../lib/api';
import { addressShort, selectedAddress, useAuth } from '../lib/auth';
import { googleMapsSearchUrl, mapsConfigured } from '../lib/maps';

const PAGE = 24;

const DIETS = [
  { v: '', l: 'All' },
  { v: 'veg', l: 'Veg' },
  { v: 'nonveg', l: 'Non-veg' },
  { v: 'jain', l: 'Jain' },
];
const PRICES = [
  { v: '', l: 'Any price' },
  { v: '150', l: 'Under ₹150' },
  { v: '300', l: 'Under ₹300' },
  { v: '500', l: 'Under ₹500' },
];
const SPICES = [
  { v: '', l: 'Any spice' },
  { v: 'mild', l: 'Mild' },
  { v: 'spicy', l: 'Spicy' },
];

const PALETTES = ['from-orange-200 to-rose-200', 'from-amber-200 to-orange-300', 'from-lime-200 to-emerald-200', 'from-sky-200 to-indigo-200', 'from-rose-200 to-fuchsia-200', 'from-yellow-200 to-amber-300'];
const pal = (s: string) => PALETTES[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % PALETTES.length];
const compact = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));

function Chip({ on, children, onClick, label }: { on: boolean; children: React.ReactNode; onClick: () => void; label?: string }) {
  return (
    <button type="button" aria-pressed={on} aria-label={label} onClick={onClick} className={`shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-semibold transition ${on ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-stone-200 bg-white text-stone-600 hover:border-stone-300'}`}>
      {children}
    </button>
  );
}

function RestaurantCard({ r, deliverable }: { r: any; deliverable: boolean }) {
  const range = r.priceMin && r.priceMax ? (r.priceMin === r.priceMax ? inr(r.priceMin) : `${inr(r.priceMin)}–${inr(r.priceMax)}`) : r.medianDishPrice ? `~${inr(r.medianDishPrice)}` : null;
  return (
    <article className="card group flex flex-col overflow-hidden transition hover:-translate-y-0.5 hover:shadow-lg" data-testid="restaurant-card">
      <Link to={`/restaurants/${r.restaurantId}`} className="relative block h-40 overflow-hidden">
        {r.imageUrl ? (
          <img src={r.imageUrl} alt={r.name} loading="lazy" className="h-full w-full object-cover transition duration-300 group-hover:scale-105" />
        ) : (
          <div className={`grid h-full w-full place-items-center bg-gradient-to-br ${pal(r.name)}`} aria-hidden>
            <span className="text-5xl font-black text-white/80 drop-shadow-sm">{r.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 1).toUpperCase() || '•'}</span>
          </div>
        )}
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 to-transparent px-3 pb-2 pt-8 text-sm font-bold text-white">{range ? `${range} per dish` : ''}</div>
        <div className="absolute left-2 top-2 flex flex-col items-start gap-1">
          {r.kind === 'store' && <span className="rounded-md bg-emerald-700 px-2 py-0.5 text-xs font-bold text-white shadow-sm" title={r.storeNotice}>TWIGGY MART</span>}
          {r.vegOnly && <span className="rounded-md bg-white px-2 py-0.5 text-xs font-bold text-green-800 shadow-sm">Pure veg</span>}
        </div>
        {!r.isOpen && <span className="absolute right-2 top-2 rounded-md bg-stone-800/90 px-2 py-0.5 text-xs font-bold text-white">Closed</span>}
      </Link>
      <div className="flex flex-1 flex-col gap-1.5 p-4">
        <Link to={`/restaurants/${r.restaurantId}`} className="truncate text-lg font-extrabold leading-tight hover:text-brand-700">{r.name}</Link>
        <div className="flex items-center gap-2 text-sm font-semibold text-stone-700">
          {r.rating != null ? (
            <span className="inline-flex items-center gap-1" title="Average of the dish ratings in the source data">
              <span className="grid h-5 w-5 place-items-center rounded-full bg-green-600"><Star className="h-3 w-3 fill-white text-white" /></span>
              {r.rating.toFixed(1)}
              {r.ratingCount ? <span className="font-normal text-stone-400">({compact(r.ratingCount)})</span> : null}
            </span>
          ) : (
            <span className="text-xs font-normal text-stone-400">Not rated</span>
          )}
          <span className="text-stone-300">•</span>
          <span className="inline-flex items-center gap-1" title="Preparation time + travel time"><Clock className="h-3.5 w-3.5" />{etaLabel(r.etaMinutes, r.distanceMethod)}</span>
        </div>
        <div className="truncate text-sm text-stone-500">{r.kind === 'store' ? 'Fruits · Bakery · Meals · Beverages · Groceries' : r.cuisines.join(', ') || 'Cuisine not listed'}</div>
        <div className="flex items-center gap-1 truncate text-xs text-stone-400">
          <span className="truncate">{[r.locality, r.city].filter(Boolean).join(', ')}{distanceLabel(r.distanceKm, r.distanceMethod) ? ` · ${distanceLabel(r.distanceKm, r.distanceMethod)}` : ''}</span>
          <a href={googleMapsSearchUrl(`${r.name} ${r.locality} ${r.city}`)} target="_blank" rel="noreferrer" title="Find on Google Maps" aria-label={`Find ${r.name} on Google Maps`} className="shrink-0 text-brand-600 hover:text-brand-700"><MapPin className="h-3.5 w-3.5" /></a>
        </div>
        {r.matchingDishes?.length > 0 && <div className="truncate text-xs text-stone-500">Try: {r.matchingDishes.slice(0, 2).map((d: any) => d.name).join(', ')}</div>}
        <div className="mt-auto flex gap-2 pt-3">
          <Link to={`/restaurants/${r.restaurantId}/menu`} className="btn-primary flex-1 py-2 text-sm">View menu</Link>
          {deliverable ? (
            <Link to={`/genie?q=${encodeURIComponent(`Order from ${r.name}`)}`} className="btn-ghost px-3 py-2 text-sm" title="Order with Genie"><Sparkles className="h-4 w-4" /></Link>
          ) : (
            <span className="chip self-center bg-amber-50 text-amber-800">Browse only</span>
          )}
        </div>
      </div>
    </article>
  );
}

/** Pick one of the six supported cities, or type an area / PIN inside one of them; the device location is optional. */
export function DeliverTo({ compact = false }: { compact?: boolean }) {
  const { setUser } = useAuth();
  const { toast } = useToast();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<'' | 'text' | 'gps'>('');
  const [err, setErr] = useState<unknown>(null);
  const apply = async (body: Record<string, unknown>) => {
    const r = await api('/api/profile/location', { body });
    setUser(r.user);
    setQ('');
    toast('success', `Delivering to ${[r.location.locality, r.location.city].filter(Boolean).join(', ')}${r.location.pincode ? ` ${r.location.pincode}` : ''}`);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = q.trim();
    if (v.length < 2) return setErr(new Error('Type a city, area or 6-digit PIN code.'));
    setBusy('text');
    setErr(null);
    try {
      await apply({ query: v });
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy('');
    }
  };
  const useGps = () => {
    setErr(null);
    if (!('geolocation' in navigator)) return setErr(new Error('Location is not available in this browser. Type your city, area or PIN code instead.'));
    setBusy('gps');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await apply({ lat: Math.round(pos.coords.latitude * 1e6) / 1e6, lng: Math.round(pos.coords.longitude * 1e6) / 1e6 });
        } catch (e2) {
          setErr(e2);
        } finally {
          setBusy('');
        }
      },
      (e) => {
        setBusy('');
        setErr(new Error(e.code === e.PERMISSION_DENIED ? 'Location permission was denied. Allow it in the browser (icon left of the address bar → Site settings → Location), or type your city, area or PIN code.' : e.code === e.TIMEOUT ? 'Finding your location took too long. Try again, or type your city, area or PIN code.' : "Your device couldn't find its location. Type your city, area or PIN code instead."));
      },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 },
    );
  };
  return (
    <form onSubmit={submit} className={compact ? 'w-full sm:w-auto' : 'w-full max-w-md'} data-testid="deliver-to">
      <div className="flex flex-wrap gap-2">
        <select aria-label="Deliver to city" className="input w-auto py-2 text-sm" value="" disabled={!!busy} onChange={(e) => { const c = SUPPORTED_CITIES.find((x) => x.city === e.target.value); if (!c) return; setBusy('text'); setErr(null); apply({ query: `${c.city}, ${c.state}` }).catch(setErr).finally(() => setBusy('')); }}>
          <option value="">City…</option>
          {SUPPORTED_CITIES.map((c) => <option key={c.city} value={c.city}>{c.city}</option>)}
        </select>
        <input aria-label="Deliver to: city, area or PIN code" className="input min-w-0 flex-1 py-2 text-sm sm:w-56" placeholder="Area or PIN, e.g. Madhavadara or 530018" maxLength={160} value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn-primary whitespace-nowrap py-2 text-sm" disabled={!!busy}>{busy === 'text' ? <Spinner /> : 'Set location'}</button>
        <button type="button" className="btn-ghost whitespace-nowrap py-2 text-sm" onClick={useGps} disabled={!!busy} title="Use your device location (asks for permission)">
          {busy === 'gps' ? <Spinner /> : <Crosshair className="h-4 w-4" />} Use current location
        </button>
      </div>
      {err ? <div className="mt-2"><ErrorBox error={err} /></div> : null}
    </form>
  );
}

/** Any food, as you type: dish name, restaurant, category, price, availability, add to cart. */
function DishResults({ data, busy, deliverable, more }: { data: any; busy: boolean; deliverable: boolean; more: () => void }) {
  const { addDish, qtyOf } = useAddToCart();
  if (!data) return busy ? <div className="mb-4 flex items-center gap-2 text-sm text-stone-500"><Spinner /> Searching dishes…</div> : null;
  return (
    <section className="mb-8" data-testid="dish-results">
      <div className="mb-2 flex items-baseline justify-between">
        <h2 className="text-xl font-extrabold">{data.total} dish{data.total === 1 ? '' : 'es'} for “{data.query}”{data.city ? ` in ${data.city}` : ''}</h2>
        {busy && <Spinner />}
      </div>
      {data.notice && <p className="mb-2 text-xs text-stone-600">{data.notice}</p>}
      {data.error && <div className="card p-5 text-sm text-red-700">Search failed: {data.error}</div>}
      {!data.error && !data.dishes.length && <div className="card p-5 text-sm text-stone-600">{data.message ?? `Nothing matches “${data.query}”.`}</div>}
      <div className="card divide-y divide-stone-100">
        {data.dishes.map((d: any) => (
          <div key={d.dishId} className="flex items-center gap-3 px-4 py-3" data-testid="dish-result">
            <span className={`h-3 w-3 shrink-0 rounded-sm border-2 ${d.diet === 'veg' ? 'border-green-600' : d.diet === 'egg' ? 'border-amber-500' : 'border-red-600'}`} title={d.diet} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-semibold">{d.name}{d.unit && <span className="ml-1.5 text-xs font-normal text-stone-500">· {d.unit}</span>}</div>
              <div className="truncate text-xs text-stone-500">
                <Link className="font-semibold text-stone-700 hover:text-brand-700" to={`/restaurants/${d.restaurant.restaurantId}/menu`}>{d.restaurant.name}</Link>
                {d.source === 'twiggy_mart' ? " (Twiggy's own catalogue)" : d.restaurant.locality ? ` · ${d.restaurant.locality}` : ''} · {d.category || 'Uncategorised'}
              </div>
            </div>
            <div className="text-right">
              <div className="font-bold">{inr(d.price)}</div>
              {d.allergenUnverified && <div className="text-[11px] font-semibold text-amber-700" title="Allergen information is not available for an allergy you avoid">Allergens unverified</div>}
              <div className={`text-[11px] ${d.available ? 'text-green-700' : 'text-stone-500'}`}>{d.availability === 'available' ? 'Available' : d.availability === 'out_of_stock' ? 'Out of stock' : 'Restaurant closed'}</div>
            </div>
            {deliverable && d.available ? (
              <button className="btn-ghost px-2.5 py-1.5 text-sm" aria-label={`Add ${d.name} to cart`} onClick={() => void addDish(d).catch(() => {})}>
                <Plus className="h-4 w-4" />{qtyOf(d.dishId) ? <span className="text-xs">{qtyOf(d.dishId)}</span> : null}
              </button>
            ) : <span className="w-9" />}
          </div>
        ))}
      </div>
      {data.total > data.dishes.length && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-xs text-stone-500">Showing {data.dishes.length} of {data.total}.</p>
          <button className="btn-ghost px-3 py-1.5 text-sm" onClick={more} disabled={busy}>{busy ? <Spinner /> : 'Show more'}</button>
        </div>
      )}
      {data.hiddenForSafety > 0 && <p className="mt-1 text-xs text-stone-500">{data.hiddenForSafety} item(s) hidden by your diet/allergy settings.</p>}
    </section>
  );
}

export default function Discover() {
  const { user } = useAuth();
  const addr = selectedAddress(user);
  const deliveryCity = user?.city || addr?.city || '';
  const [browseCity, setBrowseCity] = useState(deliveryCity);
  const [dishes, setDishes] = useState<any>(null);
  const [dishBusy, setDishBusy] = useState(false);
  const dishReq = useRef(0);
  const [cuisines, setCuisines] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [searchFocus, setSearchFocus] = useState(false);
  const [f, setF] = useState({ cuisine: '', diet: '', maxPrice: '', minRating: '', maxEtaMinutes: '', spice: '', excludeAllergens: [] as string[], showClosed: false });
  const [showMore, setShowMore] = useState(false);
  const [res, setRes] = useState<any>(null);
  const [list, setList] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [sortBy, setSortBy] = useState('relevance');
  const [showMap, setShowMap] = useState(false);

  useEffect(() => {
    api('/api/meta/cuisines').then((r) => setCuisines(r.cuisines)).catch(() => {});
  }, []);
  useEffect(() => setBrowseCity(deliveryCity), [deliveryCity]);

  const params = (offset: number, city = browseCity, q = query, ff = f) => ({
    city: city || undefined,
    query: q || undefined,
    cuisine: ff.cuisine || undefined,
    dietFilter: ff.diet === 'veg' || ff.diet === 'nonveg' ? ff.diet : undefined,
    jainOnly: ff.diet === 'jain' || undefined,
    maxPrice: ff.maxPrice || undefined,
    minRating: ff.minRating || undefined,
    maxEtaMinutes: ff.maxEtaMinutes || undefined,
    includeClosed: ff.showClosed || undefined,
    maxSpice: ff.spice === 'mild' ? 1 : undefined,
    minSpice: ff.spice === 'spicy' ? 2 : undefined,
    excludeAllergens: ff.excludeAllergens.length ? ff.excludeAllergens : undefined,
    sortBy: sortBy !== 'relevance' ? sortBy : undefined,
    limit: PAGE,
    offset,
  });

  const runSeq = useRef(0);
  const run = async (opts: { offset?: number; city?: string; q?: string; ff?: typeof f } = {}) => {
    const offset = opts.offset ?? 0;
    const id = ++runSeq.current; // only the latest request may update the page (typing fires many)
    setBusy(true);
    setErr(null);
    try {
      const r = await api(`/api/restaurants?${qs(params(offset, opts.city ?? browseCity, opts.q ?? query, opts.ff ?? f))}`);
      if (id !== runSeq.current) return;
      setRes(r);
      setList((prev) => (offset ? [...prev, ...r.restaurants] : r.restaurants));
    } catch (e) {
      if (id === runSeq.current) setErr(e);
    } finally {
      if (id === runSeq.current) setBusy(false);
    }
  };

  // Re-run restaurants whenever a filter, the city, the sort or the typed text / category chip changes.
  useEffect(() => {
    if (!browseCity) return;
    const t = setTimeout(() => void run({ offset: 0 }), query ? 300 : 0);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [browseCity, f, sortBy, query]);

  const [dishLimit, setDishLimit] = useState(12);
  useEffect(() => setDishLimit(12), [query, browseCity, f]);
  useEffect(() => {
    const q = query.trim();
    if (!q || !browseCity) {
      setDishes(null);
      return;
    }
    const id = ++dishReq.current;
    setDishBusy(true);
    const t = setTimeout(() => {
      // the same filters as the restaurant list: diet, price, spice and allergens (server-enforced)
      const p = {
        q,
        city: browseCity,
        limit: dishLimit,
        dietFilter: f.diet === 'veg' || f.diet === 'nonveg' ? f.diet : undefined,
        maxPrice: f.maxPrice || undefined,
        maxSpice: f.spice === 'mild' ? 1 : undefined,
        minSpice: f.spice === 'spicy' ? 2 : undefined,
        excludeAllergens: f.excludeAllergens.length ? f.excludeAllergens : undefined,
      };
      api(`/api/dishes/search?${qs(p)}`)
        .then((r) => id === dishReq.current && setDishes(r))
        .catch((e) => id === dishReq.current && setDishes({ query: q, total: 0, dishes: [], error: (e as Error)?.message }))
        .finally(() => id === dishReq.current && setDishBusy(false));
    }, 250);
    return () => clearTimeout(t);
  }, [query, browseCity, f, dishLimit]);

  const setFilter = (k: keyof typeof f, v: any) => setF((s) => ({ ...s, [k]: s[k] === v ? '' : v }));
  const browsingElsewhere = !!browseCity && !!deliveryCity && res?.cityFound && res.deliverable === false;
  const activeCount = [f.cuisine, f.diet, f.maxPrice, f.minRating, f.maxEtaMinutes, f.spice].filter(Boolean).length + f.excludeAllergens.length;

  const markers = useMemo<MapMarker[]>(() => {
    const m: MapMarker[] = [];
    if (addr && typeof addr.lat === 'number' && typeof addr.lng === 'number' && !browsingElsewhere) m.push({ id: 'home', lat: addr.lat, lng: addr.lng, title: addressShort(addr), kind: 'home' });
    return m;
  }, [addr, browsingElsewhere]);
  const canMap = mapsConfigured() && markers.length > 0;

  if (!deliveryCity && !browseCity) {
    return (
      <div className="mx-auto grid max-w-lg place-items-center gap-3 p-10 text-center">
        <MapPin className="h-10 w-10 text-brand-500" />
        <h1 className="text-2xl font-extrabold">Where should we deliver?</h1>
        <p className="text-sm text-stone-500">Twiggy delivers in {SUPPORTED_CITY_NAMES.join(', ')}. Pick your city or type an area / PIN code in it.</p>
        <DeliverTo />
        <Link to="/addresses?new=1" className="text-sm font-semibold text-brand-700">Or add a full address</Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl p-4 md:p-8">
      {/* Location bar */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-stone-400"><Navigation className="h-3.5 w-3.5" /> Delivering to</div>
          <div className="truncate text-lg font-extrabold">{addr ? addressShort(addr) : deliveryCity}</div>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <DeliverTo compact />
          <Link to="/addresses" className="btn-ghost whitespace-nowrap py-2 text-sm"><MapPin className="h-4 w-4" /> Saved addresses</Link>
        </div>
      </div>

      {browsingElsewhere && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-900">
          <span>Browsing <b>{res.city}</b>. These restaurants don't deliver to your address in {deliveryCity}.</span>
          <button className="font-semibold underline" onClick={() => setBrowseCity(deliveryCity)}>Back to {deliveryCity}</button>
        </div>
      )}

      {/* Search */}
      <form onSubmit={(e) => { e.preventDefault(); void run({ offset: 0 }); }} className="relative mb-3" role="search">
        <Search className="absolute left-4 top-3.5 h-5 w-5 text-stone-400" />
        <input aria-label="Search restaurants and dishes" autoComplete="off" className="input rounded-2xl py-3 pl-12 pr-28 text-base shadow-sm" placeholder="Search any food — dosa, momos, paneer, cake…" value={query} onChange={(e) => setQuery(e.target.value)} onFocus={() => setSearchFocus(true)} onBlur={() => setSearchFocus(false)} />
        <SearchSuggest query={query} inputFocused={searchFocus} onPick={(text) => { setQuery(text); void run({ offset: 0, q: text }); }} />
        {query && <button type="button" aria-label="Clear search" className="absolute right-24 top-3.5 text-stone-400" onClick={() => { setQuery(''); void run({ offset: 0, q: '' }); }}><X className="h-5 w-5" /></button>}
        <button className="btn-primary absolute right-1.5 top-1.5 py-2" disabled={busy}>{busy ? <Spinner /> : 'Search'}</button>
      </form>

      {/* Quick filters */}
      <div className="-mx-1 mb-3 flex gap-2 overflow-x-auto px-1 pb-1">
        <Chip on={showMore || activeCount > 0} onClick={() => setShowMore(!showMore)} label="Filters"><span className="inline-flex items-center gap-1"><SlidersHorizontal className="h-3.5 w-3.5" /> Filters{activeCount ? ` (${activeCount})` : ''}</span></Chip>
        {DIETS.slice(1).map((d) => <Chip key={d.v} on={f.diet === d.v} onClick={() => setFilter('diet', d.v)}>{d.l}</Chip>)}
        <Chip on={f.minRating === '4'} onClick={() => setFilter('minRating', '4')}>Rating 4.0+</Chip>
        <Chip on={f.maxEtaMinutes === '30'} onClick={() => setFilter('maxEtaMinutes', '30')}>Under 30 min</Chip>
        <Chip on={f.maxPrice === '300'} onClick={() => setFilter('maxPrice', '300')}>Under ₹300</Chip>
        <Chip on={f.spice === 'spicy'} onClick={() => setFilter('spice', 'spicy')}>Spicy</Chip>
        <Chip on={f.spice === 'mild'} onClick={() => setFilter('spice', 'mild')}>Mild</Chip>
        <select aria-label="Sort restaurants" className="shrink-0 rounded-full border border-stone-200 bg-white px-3 py-1.5 text-sm font-semibold text-stone-600" value={sortBy} onChange={(e) => setSortBy(e.target.value)}>
          <option value="relevance">Sort: Relevance</option><option value="rating">Sort: Rating</option><option value="eta">Sort: Delivery time</option>
        </select>
        {canMap && <Chip on={showMap} onClick={() => setShowMap(!showMap)}><span className="inline-flex items-center gap-1"><MapIcon className="h-3.5 w-3.5" /> Map</span></Chip>}
      </div>

      {showMore && (
        <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <div><label className="label" htmlFor="f-cuisine">Cuisine</label><select id="f-cuisine" className="input" value={f.cuisine} onChange={(e) => setF({ ...f, cuisine: e.target.value })}><option value="">All cuisines</option>{cuisines.map((c) => <option key={c}>{c}</option>)}</select></div>
          <div><label className="label" htmlFor="f-diet">Diet</label><select id="f-diet" className="input" value={f.diet} onChange={(e) => setF({ ...f, diet: e.target.value })}>{DIETS.map((d) => <option key={d.v} value={d.v}>{d.l}</option>)}</select></div>
          <div><label className="label" htmlFor="f-price">Dish price</label><select id="f-price" className="input" value={f.maxPrice} onChange={(e) => setF({ ...f, maxPrice: e.target.value })}>{PRICES.map((d) => <option key={d.v} value={d.v}>{d.l}</option>)}</select></div>
          <div><label className="label" htmlFor="f-rating">Rating</label><select id="f-rating" className="input" value={f.minRating} onChange={(e) => setF({ ...f, minRating: e.target.value })}><option value="">Any rating</option>{['3.5', '4', '4.3', '4.5'].map((r) => <option key={r} value={r}>{r}+</option>)}</select></div>
          <div><label className="label" htmlFor="f-eta">Delivery time</label><select id="f-eta" className="input" value={f.maxEtaMinutes} onChange={(e) => setF({ ...f, maxEtaMinutes: e.target.value })}><option value="">Any time</option>{['20', '30', '40', '60'].map((m) => <option key={m} value={m}>Under {m} min</option>)}</select></div>
          <div><label className="label" htmlFor="f-spice">Spice</label><select id="f-spice" className="input" value={f.spice} onChange={(e) => setF({ ...f, spice: e.target.value })}>{SPICES.map((d) => <option key={d.v} value={d.v}>{d.l}</option>)}</select></div>
          <div className="sm:col-span-2"><div className="label">Avoid allergens</div><div className="flex flex-wrap gap-1.5">{ALLERGENS.map((a) => <button type="button" key={a} aria-pressed={f.excludeAllergens.includes(a)} onClick={() => setF({ ...f, excludeAllergens: f.excludeAllergens.includes(a) ? f.excludeAllergens.filter((x) => x !== a) : [...f.excludeAllergens, a] })} className={`chip border ${f.excludeAllergens.includes(a) ? 'border-red-300 bg-red-50 text-red-700' : 'border-stone-200 text-stone-600'}`}>{a.replace('_', ' ')}</button>)}</div></div>
          <label className="flex items-center gap-2 self-end pb-2 text-sm text-stone-700"><input type="checkbox" checked={f.showClosed} onChange={(e) => setF({ ...f, showClosed: e.target.checked })} /> Include closed restaurants</label>
          <div className="flex items-end sm:col-span-2 lg:col-span-4"><button type="button" className="text-sm font-semibold text-brand-700" onClick={() => setF({ cuisine: '', diet: '', maxPrice: '', minRating: '', maxEtaMinutes: '', spice: '', excludeAllergens: [], showClosed: false })}>Clear all filters</button></div>
        </div>
      )}

      {showMap && canMap && <MapView markers={markers} className="mb-5 h-72 w-full" />}

      <ErrorBox error={err} />

      {res?.storeOnly && (
        <div className="mb-4 flex gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900" data-testid="store-only-notice">
          <ShoppingBasket className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{res.message}</span>
        </div>
      )}

      {/* Twiggy Mart categories: fruits, bakery, meals, beverages, groceries (searchable everywhere) */}
      <div className="-mx-1 mb-4 flex gap-2 overflow-x-auto px-1 pb-1" aria-label="Twiggy Mart categories">
        {[['Fresh Fruits', '🍎 Fruits'], ['Cakes & Bakery', '🎂 Cakes & Bakery'], ['Meals', '🍛 Meals'], ['Beverages', '🥤 Beverages'], ['Daily Groceries', '🛒 Groceries']].map(([cat, label]) => (
          <Chip key={cat} on={query === cat} onClick={() => setQuery(query === cat ? '' : cat)}>{label}</Chip>
        ))}
      </div>

      {query.trim() && <DishResults data={dishes} busy={dishBusy} deliverable={res?.deliverable !== false} more={() => setDishLimit((n) => Math.min(60, n + 12))} />}

      {/* Results */}
      {res && (res.cityFound || list.length > 0) && (
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-xl font-extrabold">{res.cityFound ? `${res.totalRestaurants} restaurant${res.totalRestaurants === 1 ? '' : 's'} in ${res.city}` : `Order on Twiggy in ${res.city}`}</h2>
          {user?.diet && user.diet !== 'nonveg' && <span className="text-xs text-stone-400">Showing {user.diet} options from your profile</span>}
        </div>
      )}

      {res && !list.length && !busy && (
        <div className="card grid place-items-center gap-2 px-6 py-12 text-center">
          <Search className="h-8 w-8 text-stone-400" />
          <div className="font-bold">Nothing matches these filters</div>
          <button className="text-sm font-semibold text-brand-700" onClick={() => { setQuery(''); setF({ cuisine: '', diet: '', maxPrice: '', minRating: '', maxEtaMinutes: '', spice: '', excludeAllergens: [], showClosed: false }); }}>Clear filters</button>
        </div>
      )}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {list.map((r) => <RestaurantCard key={r.restaurantId} r={r} deliverable={res?.deliverable !== false} />)}
      </div>
      {res && list.length < (res.totalRestaurants ?? 0) && (
        <div className="mt-6 text-center"><button className="btn-ghost" disabled={busy} onClick={() => void run({ offset: list.length })}>{busy ? <Spinner /> : `Show more (${res.totalRestaurants - list.length})`}</button></div>
      )}
      {list.length > 0 && <p className="mt-4 text-xs text-stone-400">Distances are estimates. Diet, spice and allergen tags are inferred from dish names.</p>}

    </div>
  );
}

