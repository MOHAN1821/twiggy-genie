import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Crosshair, MapPin, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import { ErrorBox, Spinner } from '../components/ui';
import { TypeIcon } from '../components/AddressPill';
import { api } from '../lib/api';
import { addressLine, addressLines, useAuth, type Address } from '../lib/auth';
import { useCart } from '../lib/cart';
import { normalizeState } from '../lib/india';
import { SUPPORTED_CITIES, notServedMessage, toSupportedCity } from '../lib/cities';
import { attachPlacesAutocomplete, googleReverseGeocode, mapsConfigured } from '../lib/maps';

type Form = {
  type: 'home' | 'work' | 'other';
  label: string;
  house: string;
  building: string;
  street: string;
  landmark: string;
  locality: string;
  city: string;
  state: string;
  pincode: string;
  lat?: number;
  lng?: number;
  fromGeolocation?: boolean;
  instructions?: string;
  /** city reported together with the coordinates; editing the city away from it drops the coordinates */
  geoCity?: string;
};
const EMPTY: Form = { type: 'home', label: '', house: '', building: '', street: '', landmark: '', locality: '', city: '', state: '', pincode: '', instructions: '' };
const TYPES: Array<{ v: Form['type']; l: string }> = [
  { v: 'home', l: 'Home' },
  { v: 'work', l: 'Work' },
  { v: 'other', l: 'Other' },
];

type GeoState = { kind: 'idle' | 'busy' | 'ok' | 'error'; msg?: string };

type Rev = { house: string; building: string; street: string; locality: string; city: string; state: string; pincode: string; source: string };
/**
 * Coordinates → address fields. Order: Twiggy server (/api/geo/reverse → Google Geocoding API if
 * GOOGLE_MAPS_API_KEY is set, else OpenStreetMap) → browser Google Geocoder (VITE key) → OpenStreetMap
 * directly from the browser. Throws if every provider fails — the form is never filled with a guess.
 */
async function reverseGeocode(lat: number, lng: number): Promise<Rev> {
  const errors: string[] = [];
  try {
    const r = await api(`/api/geo/reverse?lat=${lat}&lng=${lng}`);
    if (r.result?.city) return { ...r.result, source: r.provider === 'google' ? 'Google Maps' : 'OpenStreetMap' };
    if (r.error) errors.push(r.error);
  } catch (e) {
    errors.push((e as Error).message);
  }
  const g = await googleReverseGeocode(lat, lng);
  if (g?.city) return { house: g.house ?? '', building: g.building ?? '', street: g.street ?? '', locality: g.locality ?? '', city: g.city, state: g.state ?? '', pincode: g.pincode ?? '', source: 'Google Maps' };
  try {
    const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&lat=${lat}&lon=${lng}`, { headers: { Accept: 'application/json' } });
    if (r.ok) {
      const a = (await r.json()).address ?? {};
      const city = a.city ?? a.town ?? a.village ?? a.municipality ?? a.county ?? '';
      if (city) return { house: a.house_number ?? '', building: a.building ?? '', street: a.road ?? '', locality: a.suburb ?? a.neighbourhood ?? a.quarter ?? '', city, state: a.state ?? '', pincode: String(a.postcode ?? '').replace(/\s/g, ''), source: 'OpenStreetMap' };
    } else errors.push(`OpenStreetMap ${r.status}`);
  } catch (e) {
    errors.push((e as Error).message);
  }
  throw new Error(errors.join('; ') || 'address lookup failed');
}

/** Same rules as the server: required fields + Indian pincode. Returns field → message. */
export function validateAddress(f: { house: string; street: string; city: string; state: string; pincode: string }): Record<string, string> {
  const e: Record<string, string> = {};
  if (!f.house.trim()) e.house = 'Enter your house / flat number';
  if (!f.street.trim()) e.street = 'Enter your street / road';
  const c = toSupportedCity(f.city);
  if (!f.city.trim()) e.city = 'Choose your city';
  else if (!c) e.city = `Choose one of: ${SUPPORTED_CITIES.map((x) => x.city).join(', ')}`;
  if (c && f.state.trim() && normalizeState(f.state) !== c.state) e.state = `${c.city} is in ${c.state}`;
  if (!f.pincode.trim()) e.pincode = 'Enter your pincode';
  else if (!/^[1-9]\d{5}$/.test(f.pincode.trim())) e.pincode = 'Enter a valid 6-digit Indian pincode';
  else if (c && !c.pin.test(f.pincode.trim())) e.pincode = `${f.pincode.trim()} is not a ${c.city} PIN code (${c.pinHint})`;
  return e;
}

export default function Addresses() {
  const { user, setUser } = useAuth();
  const { refresh } = useCart();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const setup = params.get('setup') === '1' || (user?.addresses.length ?? 0) === 0;
  const [editing, setEditing] = useState<string | null>(null); // address id or 'new'
  const [f, setF] = useState<Form>(EMPTY);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const savingRef = useRef(false);
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<string | null>(null);
  const [geo, setGeo] = useState<GeoState>({ kind: 'idle' });
  const [cities, setCities] = useState<Array<{ city: string; state: string; restaurants: number }>>([]);
  const [localities, setLocalities] = useState<string[]>([]);
  const [q, setQ] = useState('');
  const [showSug, setShowSug] = useState(false);
  const [remote, setRemote] = useState<any[]>([]);
  const [sugBusy, setSugBusy] = useState(false);
  // Suggestions for ANY Indian place (server: Google Places Autocomplete or Photon/OpenStreetMap), debounced.
  useEffect(() => {
    const t = q.trim();
    if (t.length < 3) return setRemote([]);
    let off = false;
    setSugBusy(true);
    const h = setTimeout(async () => {
      try {
        const r = await api(`/api/geo/suggest?q=${encodeURIComponent(t)}`);
        if (!off) setRemote(r.suggestions ?? []);
      } catch {
        if (!off) setRemote([]);
      } finally {
        if (!off) setSugBusy(false);
      }
    }, 350);
    return () => {
      off = true;
      clearTimeout(h);
    };
  }, [q]);
  const gRef = useRef<HTMLDivElement>(null);
  const [googleSearch, setGoogleSearch] = useState(false);

  // Google Places Autocomplete (only when VITE_GOOGLE_MAPS_API_KEY is set); otherwise the built-in search below.
  useEffect(() => {
    if (!editing || !mapsConfigured() || !gRef.current) return;
    let cleanup: (() => void) | null = null;
    let off = false;
    void attachPlacesAutocomplete(gRef.current, (a) => {
      const sc = toSupportedCity(a.city);
      if (!sc) return setGeo({ kind: 'error', msg: notServedMessage(a.city ?? '') });
      a = { ...a, city: sc.city, state: sc.state };
      setF((x) => ({
        ...x,
        house: a.house || x.house,
        building: a.building || x.building,
        street: a.street || x.street,
        locality: a.locality || '',
        city: a.city || x.city,
        state: a.state || x.state,
        pincode: a.pincode || x.pincode,
        lat: a.lat,
        lng: a.lng,
        fromGeolocation: false,
        geoCity: a.city || undefined,
      }));
      setGeo({ kind: 'ok', msg: `Selected: ${a.formatted ?? [a.locality, a.city].filter(Boolean).join(', ')}. Add your house / flat number.` });
    }).then((c) => {
      if (off) c?.();
      else {
        cleanup = c;
        setGoogleSearch(!!c);
      }
    });
    return () => {
      off = true;
      cleanup?.();
      setGoogleSearch(false);
    };
  }, [editing]);

  useEffect(() => {
    api('/api/meta/cities').then((r) => setCities(r.cities)).catch(() => setCities([]));
  }, []);
  useEffect(() => {
    if (setup || params.get('new') === '1') {
      setEditing('new');
      setF(EMPTY);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!f.city) return setLocalities([]);
    api(`/api/meta/localities?city=${encodeURIComponent(f.city)}`).then((r) => setLocalities(r.localities)).catch(() => setLocalities([]));
  }, [f.city]);

  const suggestions = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (t.length < 2) return [];
    const cs = cities.filter((c) => c.city.toLowerCase().includes(t) || c.state.toLowerCase().includes(t)).slice(0, 5).map((c) => ({ kind: 'city' as const, title: c.city, sub: c.state, city: c.city, state: c.state }));
    const ls = localities.filter((l) => l.toLowerCase().includes(t)).slice(0, 6).map((l) => ({ kind: 'area' as const, title: l, sub: f.city, city: f.city, state: f.state }));
    const places = remote.filter((r: any) => !r.city || toSupportedCity(r.city)).map((r: any) => ({ kind: 'place' as const, title: r.label, sub: r.sub, city: r.city, state: r.state, place: r }));
    const own: never[] = []; // a typed name is never used as a city — only the six supported cities
    return [...ls, ...cs, ...places, ...own] as Array<{ kind: 'area' | 'city' | 'place' | 'typed'; title: string; sub: string; city: string; state: string; place?: any }>;
  }, [q, cities, localities, f.city, f.state, remote]);

  // Coordinates stay only while the city matches the one they were detected with (or none was detected).
  const dropCoords = (s: Form, city: string) => (s.lat !== undefined && s.geoCity && city.trim().toLowerCase() !== s.geoCity.toLowerCase() ? { lat: undefined, lng: undefined, fromGeolocation: false, geoCity: undefined } : {});
  const set = (k: keyof Form, v: any) => {
    setFieldErr((e) => (e[k as string] ? Object.fromEntries(Object.entries(e).filter(([x]) => x !== k)) : e));
    setF((s) => ({ ...s, [k]: v, ...(k === 'city' ? dropCoords(s, v) : {}) }));
  };

  const DENIED_HELP =
    'Location is blocked for this site. In Chrome, click the icon left of the address bar → Site settings → Location → Allow, then reload and try again. Or type your address below.';
  const useCurrentLocation = async () => {
    if (!('geolocation' in navigator)) {
      setGeo({ kind: 'error', msg: 'Location is not available in this browser. Please type your address below.' });
      return;
    }
    // If the site is already blocked the browser won't ask again — say how to unblock it.
    try {
      const p = await navigator.permissions?.query({ name: 'geolocation' as PermissionName });
      if (p?.state === 'denied') return setGeo({ kind: 'error', msg: DENIED_HELP });
    } catch {
      /* permissions API not available — just ask */
    }
    setGeo({ kind: 'busy', msg: 'Finding your location… allow it if the browser asks.' });
    const onPos = async (pos: GeolocationPosition) => {
      const { latitude: lat, longitude: lng, accuracy } = pos.coords;
      const acc = Number.isFinite(accuracy) ? ` (accuracy ±${accuracy >= 1000 ? `${(accuracy / 1000).toFixed(1)} km` : `${Math.round(accuracy)} m`})` : '';
      setGeo({ kind: 'busy', msg: 'Got your location. Looking up the address…' });
      try {
        const { source, ...a0 } = await reverseGeocode(lat, lng);
        const sc = toSupportedCity(a0.city);
        if (!sc) {
          setGeo({ kind: 'error', msg: `${notServedMessage(`Your current location (${a0.city || 'unknown city'})`)} Or pick a city below and type your address.` });
          return;
        }
        const a = { ...a0, city: sc.city, state: sc.state, pincode: sc.pin.test(a0.pincode) ? a0.pincode : '' };
        // Fill ONLY what the provider returned for these exact device coordinates; never keep stale fields from another address.
        setF((s) => ({ ...s, house: a.house || s.house, building: a.building || s.building, street: a.street || '', locality: a.locality || '', city: a.city || '', state: normalizeState(a.state) ?? a.state ?? '', pincode: a.pincode || '', lat, lng, fromGeolocation: true, geoCity: a.city || undefined }));
        setFieldErr({});
        const missing = Object.keys(validateAddress({ house: a.house, street: a.street, city: a.city, state: a.state, pincode: a.pincode }));
        setGeo({ kind: 'ok', msg: `Your device location${acc}, address from ${source}: ${[a.street, a.locality, a.city, a.state, a.pincode].filter(Boolean).join(', ')}. Check it${missing.length ? ` and fill in ${missing.map((m) => (m === 'house' ? 'house / flat no.' : m)).join(', ')}` : ''}, then save.` });
      } catch {
        setF((s) => ({ ...s, lat, lng, fromGeolocation: true }));
        setGeo({ kind: 'error', msg: `We got your device location${acc} but couldn't look up its address. Please fill in the fields below — the coordinates will be saved with them.` });
      }
    };
    const onErr = (e: GeolocationPositionError, retried: boolean) => {
      if (e.code === e.PERMISSION_DENIED) return setGeo({ kind: 'error', msg: DENIED_HELP });
      if (!retried) {
        // Laptops often fail the quick network-based fix; try once more allowing GPS / a longer wait.
        navigator.geolocation.getCurrentPosition(onPos, (e2) => onErr(e2, true), { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
        return;
      }
      setGeo({
        kind: 'error',
        msg:
          e.code === e.TIMEOUT
            ? 'Finding your location took too long. Try again, or type your address below.'
            : "Your device couldn't find its location. On Windows, turn on Settings → Privacy & security → Location (and 'Let apps access your location'), then try again — or type your address below.",
      });
    };
    navigator.geolocation.getCurrentPosition(onPos, (e) => onErr(e, false), { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 });
  };

  const startEdit = (a?: Address) => {
    setErr(null);
    setGeo({ kind: 'idle' });
    setQ('');
    if (!a) {
      setEditing('new');
      setF(EMPTY);
      return;
    }
    setEditing(a.id);
    setF({ type: a.type, label: a.label, house: a.house || (!a.street ? a.line1 : ''), building: a.building, street: a.street, landmark: a.landmark, locality: a.locality, city: a.city, state: a.state, pincode: a.pincode, lat: a.lat ?? undefined, lng: a.lng ?? undefined, fromGeolocation: a.fromGeolocation, instructions: a.instructions ?? '' });
  };

  const pickSuggestion = async (s: { kind: string; title: string; city: string; state: string; place?: any }) => {
    setShowSug(false);
    setQ('');
    if (s.kind !== 'place') {
      const sc = toSupportedCity(s.city);
      if (!sc) return setGeo({ kind: 'error', msg: notServedMessage(s.city) });
      s = { ...s, city: sc.city, state: sc.state };
      setF((x) => ({ ...x, city: s.city, state: s.state || x.state, locality: s.kind === 'area' ? s.title : x.city === s.city ? x.locality : '', lat: undefined, lng: undefined, fromGeolocation: false, geoCity: undefined }));
      return;
    }
    let p = s.place;
    if (p.source === 'google' && p.placeId && !p.city) {
      try {
        p = (await api(`/api/geo/place/${encodeURIComponent(p.placeId)}`)).place;
      } catch {
        setGeo({ kind: 'error', msg: "Couldn't load that place. Please fill in the fields." });
        return;
      }
    }
    const psc = toSupportedCity(p.city);
    if (!psc) return setGeo({ kind: 'error', msg: notServedMessage([p.label, p.city].filter(Boolean).join(', ')) });
    p = { ...p, city: psc.city, state: psc.state, pincode: psc.pin.test(p.pincode ?? '') ? p.pincode : '' };
    setFieldErr({});
    setF((x) => ({
      ...x,
      house: p.house || x.house,
      street: p.street || (p.label && p.label !== p.city && p.label !== p.locality ? '' : x.street) || x.street,
      locality: p.locality || (p.label !== p.city ? (p.street ? '' : p.label) : '') || '',
      city: p.city || x.city,
      state: p.state || x.state,
      pincode: p.pincode || x.pincode,
      lat: typeof p.lat === 'number' ? p.lat : undefined,
      lng: typeof p.lng === 'number' ? p.lng : undefined,
      fromGeolocation: false,
      geoCity: p.city || undefined,
    }));
    setGeo({ kind: 'ok', msg: `Selected ${[p.label, p.sub].filter(Boolean).join(' — ')}. Check the fields, add what's missing, then save.` });
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (savingRef.current) return; // no double submission
    setErr(null);
    setSaved(null);
    let cur = f;
    if (!cur.city.trim() && q.trim()) {
      // a place typed in the search box but not picked → use it as the city
      const t = q.trim().replace(/\s+/g, ' ');
      const known = toSupportedCity(t);
      cur = { ...cur, city: known ? known.city : '', state: known ? known.state : cur.state };
      setF(cur);
      setQ('');
    }
    const sc = toSupportedCity(cur.city);
    if (sc) cur = { ...cur, city: sc.city, state: sc.state }; // the state always follows the chosen city
    const fe = validateAddress(cur);
    setFieldErr(fe);
    if (Object.keys(fe).length) {
      const first = ['house', 'street', 'city', 'state', 'pincode'].find((k) => fe[k]);
      const el = document.getElementById({ house: 'a-house', street: 'a-street', city: 'a-city', state: 'a-state', pincode: 'a-pin' }[first!]!);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus();
      return setErr(new Error(`Please complete: ${Object.values(fe).join(', ').toLowerCase()}.`));
    }
    savingRef.current = true;
    setBusy(true);
    try {
      const { geoCity: _g, ...rest } = cur;
      const body: Record<string, unknown> = {
        ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v])),
        label: cur.type === 'other' && cur.label.trim() ? cur.label.trim() : undefined,
      };
      if (cur.lat === undefined) {
        delete body.lat;
        delete body.lng;
        body.fromGeolocation = false;
        // Best-effort coordinates for the typed address (kept only if the geocoder agrees on the city).
        try {
          const qtext = [cur.street, cur.locality, cur.city, cur.state, cur.pincode, 'India'].filter((x) => x && x.trim()).join(', ');
          const g = await Promise.race([api(`/api/geo/geocode?q=${encodeURIComponent(qtext)}`), new Promise<null>((r) => setTimeout(() => r(null), 5000))]);
          const res = (g as any)?.result;
          const norm = (x: string) => x.toLowerCase().replace(/[^a-z]/g, '');
          if (res && res.city && (norm(res.city).includes(norm(cur.city)) || norm(cur.city).includes(norm(res.city)))) {
            body.lat = res.lat;
            body.lng = res.lng;
          }
        } catch {
          /* optional */
        }
      }
      const r = editing === 'new' ? await api('/api/profile/addresses', { body: { ...body, isDefault: true } }) : await api(`/api/profile/addresses/${editing}`, { method: 'PATCH', body });
      const savedId: string = editing === 'new' ? r.addressId : editing!;
      // Success only after reading it back from the database.
      const check = await api('/api/profile/addresses');
      const stored = check.addresses.find((a: Address) => a.id === savedId);
      if (!stored) throw new Error('The server did not confirm the address. Please try again.');
      setUser(r.user);
      await refresh();
      setEditing(null);
      setFieldErr({});
      setSaved(`${r.duplicate ? 'This address was already saved — selected it' : 'Address saved'}: ${addressLine(stored)}`);
      if (setup) {
        const next = sessionStorage.getItem('twiggy.next');
        sessionStorage.removeItem('twiggy.next');
        setTimeout(() => nav(next && next.startsWith('/group/') ? next : '/discover', { replace: true }), 900);
      }
    } catch (e2) {
      setErr(e2);
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  };

  const act = async (fn: () => Promise<any>) => {
    setErr(null);
    try {
      setUser((await fn()).user);
      await refresh();
    } catch (e) {
      setErr(e);
    }
  };

  return (
    <div className="mx-auto max-w-5xl p-4 md:p-8">
      <div className="mb-6 flex items-start gap-3">
        <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-brand-500 to-chili-500 text-white shadow-md"><MapPin className="h-6 w-6" /></div>
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight md:text-3xl">{setup ? 'Where should we deliver?' : 'Delivery addresses'}</h1>
          <p className="mt-1 text-sm text-stone-500">{setup ? 'Set your delivery location to start ordering. Genie and search will use it automatically.' : 'Choose where your food goes. Genie uses the selected address for restaurants and delivery time.'}</p>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        {!setup && (
          <div className="space-y-3 lg:col-span-2">
            <div className="flex items-center justify-between"><h2 className="text-sm font-bold uppercase tracking-wide text-stone-500">Saved addresses</h2><button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => startEdit()}><Plus className="h-3.5 w-3.5" /> Add new</button></div>
            {user?.addresses.map((a) => {
              const selected = a.id === user.selectedAddressId;
              return (
                <div key={a.id} className={`card p-4 transition ${selected ? 'ring-2 ring-brand-300' : ''}`}>
                  <div className="flex items-start gap-3">
                    <div className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-stone-100 text-stone-600"><TypeIcon type={a.type} /></div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 font-bold">{a.label}{selected && <span className="chip bg-brand-50 text-brand-700"><CheckCircle2 className="h-3 w-3" /> Delivering here</span>}{a.id === user.defaultAddressId && <span className="chip bg-stone-100 text-stone-600">Default</span>}</div>
                      <address className="mt-1 space-y-0.5 text-sm not-italic leading-snug text-stone-600" data-testid="address-lines">
                        {addressLines(a).map((l, i) => <div key={i} className={i === 0 ? 'font-semibold text-stone-800' : ''}>{l}</div>)}
                      </address>
                      <a className="mt-1 inline-block text-xs font-semibold text-brand-700 underline" target="_blank" rel="noreferrer" href={typeof a.lat === 'number' && typeof a.lng === 'number' ? `https://www.google.com/maps/search/?api=1&query=${a.lat},${a.lng}` : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([a.street, a.locality, a.city, a.state, a.pincode].filter(Boolean).join(', '))}`}>View on map</a>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {!selected && <button className="btn-primary px-3 py-1.5 text-xs" onClick={() => act(() => api(`/api/profile/addresses/${a.id}/select`, { method: 'POST' }))}>Deliver here</button>}
                    {a.id !== user.defaultAddressId && <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => act(() => api(`/api/profile/addresses/${a.id}/default`, { method: 'POST' }))}>Set as default</button>}
                    <button className="btn-ghost px-3 py-1.5 text-xs" onClick={() => startEdit(a)}><Pencil className="h-3.5 w-3.5" /> Edit</button>
                    <button className="btn-ghost px-3 py-1.5 text-xs text-red-600" onClick={() => window.confirm(`Delete "${a.label}" address?`) && act(() => api(`/api/profile/addresses/${a.id}`, { method: 'DELETE' }))}><Trash2 className="h-3.5 w-3.5" /> Delete</button>
                  </div>
                </div>
              );
            })}
            {!user?.addresses.length && <div className="card p-6 text-center text-sm text-stone-500">No saved addresses yet.</div>}
          </div>
        )}

        <div className={setup ? 'lg:col-span-5 lg:mx-auto lg:w-full lg:max-w-2xl' : 'lg:col-span-3'}>
          {!editing && <ErrorBox error={err} />}
          {saved && <div role="status" data-testid="address-saved" className="mt-2 flex items-center gap-2 rounded-xl bg-green-50 px-4 py-3 text-sm font-semibold text-green-800"><CheckCircle2 className="h-4 w-4 shrink-0" /> {saved}{setup ? ' — taking you to restaurants…' : ''}</div>}
          {editing ? (
            <form onSubmit={save} className="card mt-2 space-y-4 p-5" autoComplete="off">
              <div className="flex items-center gap-2 text-lg font-extrabold"><MapPin className="h-5 w-5 text-brand-500" /> {editing === 'new' ? 'Add delivery address' : 'Edit address'}</div>

              <div className="grid gap-2 sm:grid-cols-2" role="group" aria-label="How do you want to add the address?">
                <button type="button" onClick={() => void useCurrentLocation()} disabled={geo.kind === 'busy'} className="flex items-center gap-3 rounded-xl border border-brand-200 bg-brand-50/60 px-4 py-3 text-left transition hover:bg-brand-50 disabled:opacity-70">
                  {geo.kind === 'busy' ? <Spinner className="h-5 w-5 text-brand-600" /> : <Crosshair className="h-5 w-5 text-brand-600" />}
                  <span><span className="block text-sm font-bold text-brand-700">Use current location</span><span className="block text-xs text-stone-500">Detect and fill the address for you</span></span>
                </button>
                <button type="button" onClick={() => { setGeo({ kind: 'idle' }); document.getElementById('a-search')?.focus(); }} className="flex items-center gap-3 rounded-xl border border-stone-200 bg-white px-4 py-3 text-left transition hover:bg-stone-50">
                  <Pencil className="h-5 w-5 text-stone-600" />
                  <span><span className="block text-sm font-bold text-stone-800">Enter address manually</span><span className="block text-xs text-stone-500">Pick your city, then fill the details</span></span>
                </button>
              </div>
              {!mapsConfigured() && geo.kind === 'idle' && <div className="text-xs text-stone-400">Google Maps isn't configured, so the address is looked up with OpenStreetMap. You can always type it.</div>}
              {geo.msg && <div role="status" className={`rounded-lg px-3 py-2 text-xs ${geo.kind === 'ok' ? 'bg-green-50 text-green-800' : geo.kind === 'busy' ? 'bg-stone-50 text-stone-600' : 'bg-amber-50 text-amber-900'}`}>{geo.msg}</div>}

              {mapsConfigured() && (
                <div>
                  <div className="label">Search on Google Maps</div>
                  <div ref={gRef} className="gmaps-autocomplete" />
                  {!googleSearch && <div className="mt-1 text-xs text-stone-400">Loading Google search…</div>}
                </div>
              )}
              <div className="relative">
                <label className="label" htmlFor="a-search">Search area or street (in our six cities)</label>
                <div className="relative"><Search className="absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
                  <input id="a-search" className="input pl-9" placeholder="e.g. Madhavadara, Visakhapatnam or Indiranagar, Bengaluru" value={q} onFocus={() => setShowSug(true)} onBlur={() => setTimeout(() => setShowSug(false), 150)} onChange={(e) => { setQ(e.target.value); setShowSug(true); }} />
                </div>
                {showSug && sugBusy && q.trim().length >= 3 && <div className="mt-1 text-xs text-stone-400">Searching places…</div>}
                {showSug && suggestions.length > 0 && (
                  <div className="absolute z-20 mt-1 w-full rounded-xl border border-stone-200 bg-white p-1 shadow-lg">
                    {suggestions.map((s) => (
                      <button type="button" key={`${s.kind}-${s.title}-${s.sub}`} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-stone-50" onMouseDown={(e) => e.preventDefault()} onClick={() => void pickSuggestion(s)}>
                        <MapPin className="h-4 w-4 text-stone-400" /><span className="font-semibold">{s.title}</span><span className="truncate text-xs text-stone-400">{s.kind === 'area' ? `Area · ${s.sub}` : s.sub}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div><label className="label" htmlFor="a-house">House / flat no. *</label><input id="a-house" aria-invalid={!!fieldErr.house} className={`input ${fieldErr.house ? "border-red-400" : ""}`} value={f.house} onChange={(e) => set('house', e.target.value)} placeholder="e.g. Flat 302" />{fieldErr.house && <div className="mt-1 text-xs text-red-600">{fieldErr.house}</div>}</div>
                <div><label className="label" htmlFor="a-building">Building / apartment (optional)</label><input id="a-building" className="input" value={f.building} onChange={(e) => set('building', e.target.value)} placeholder="e.g. Green Residency" /></div>
                <div className="sm:col-span-2"><label className="label" htmlFor="a-street">Street / road *</label><input id="a-street" aria-invalid={!!fieldErr.street} className={`input ${fieldErr.street ? "border-red-400" : ""}`} value={f.street} onChange={(e) => set('street', e.target.value)} placeholder="e.g. 100 Feet Road" />{fieldErr.street && <div className="mt-1 text-xs text-red-600">{fieldErr.street}</div>}</div>
                <div><label className="label" htmlFor="a-landmark">Landmark (optional)</label><input id="a-landmark" className="input" value={f.landmark} onChange={(e) => set('landmark', e.target.value)} placeholder="e.g. Near metro station" /></div>
                <div><label className="label" htmlFor="a-locality">Area / locality (optional)</label><input id="a-locality" className="input" list="a-localities" value={f.locality} onChange={(e) => set('locality', e.target.value)} placeholder="e.g. Indiranagar" /><datalist id="a-localities">{localities.map((l) => <option key={l} value={l} />)}</datalist></div>
                <div><label className="label" htmlFor="a-city">City *</label><select id="a-city" aria-invalid={!!fieldErr.city} className={`input ${fieldErr.city ? "border-red-400" : ""}`} value={toSupportedCity(f.city)?.city ?? ''} onChange={(e) => { const c = SUPPORTED_CITIES.find((x) => x.city === e.target.value); setF((s) => ({ ...s, city: c?.city ?? '', state: c?.state ?? '', locality: s.city === (c?.city ?? '') ? s.locality : '', ...dropCoords(s, c?.city ?? '') })); setFieldErr((fe) => ({ ...fe, city: '', state: '' })); }}><option value="">Choose a city</option>{SUPPORTED_CITIES.map((c) => { const n = cities.find((x) => x.city === c.city)?.restaurants; return <option key={c.city} value={c.city}>{c.city}{n === 0 ? ' (Twiggy Mart only for now)' : ''}</option>; })}</select>{fieldErr.city && <div className="mt-1 text-xs text-red-600">{fieldErr.city}</div>}</div>
                <div><label className="label" htmlFor="a-state">State</label><input id="a-state" readOnly tabIndex={-1} aria-invalid={!!fieldErr.state} className={`input bg-stone-50 text-stone-600 ${fieldErr.state ? "border-red-400" : ""}`} value={toSupportedCity(f.city)?.state ?? ''} placeholder="Filled from the city" />{fieldErr.state && <div className="mt-1 text-xs text-red-600">{fieldErr.state}</div>}</div>
                <div><label className="label" htmlFor="a-pin">Pincode *</label><input id="a-pin" aria-invalid={!!fieldErr.pincode} className={`input ${fieldErr.pincode ? "border-red-400" : ""}`} inputMode="numeric" maxLength={6} value={f.pincode} onChange={(e) => set('pincode', e.target.value.replace(/\D/g, ''))} placeholder={toSupportedCity(f.city) ? `6 digits (${toSupportedCity(f.city)!.pinHint})` : '6 digits'} />{fieldErr.pincode && <div className="mt-1 text-xs text-red-600">{fieldErr.pincode}</div>}</div>
              </div>
              {toSupportedCity(f.city) && cities.find((c) => c.city === toSupportedCity(f.city)!.city)?.restaurants === 0 && <div className="rounded-lg bg-stone-50 px-3 py-2 text-xs text-stone-600">Twiggy has no partner restaurant menus in {toSupportedCity(f.city)!.city} yet. You can order from Twiggy Mart and see real restaurants nearby.</div>}

              <div><label className="label" htmlFor="a-instructions">Delivery instructions (optional)</label><textarea id="a-instructions" className="input min-h-[60px]" maxLength={200} placeholder="e.g. Ring the bell twice, leave at the gate" value={f.instructions ?? ''} onChange={(e) => set('instructions', e.target.value)} /></div>

              <div>
                <div className="label">Save address as</div>
                <div className="flex gap-2">
                  {TYPES.map((t) => (
                    <button type="button" key={t.v} aria-pressed={f.type === t.v} onClick={() => set('type', t.v)} className={`flex items-center gap-1.5 rounded-xl border px-4 py-2 text-sm font-semibold transition ${f.type === t.v ? 'border-brand-400 bg-brand-50 text-brand-700' : 'border-stone-200 text-stone-600 hover:bg-stone-50'}`}>
                      <TypeIcon type={t.v} /> {t.l}
                    </button>
                  ))}
                </div>
                {f.type === 'other' && <input className="input mt-2" placeholder="Name this address (e.g. Mom's place)" value={f.label} onChange={(e) => set('label', e.target.value)} />}
              </div>

              {err ? <div role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{err instanceof Error ? err.message : String((err as any)?.message ?? 'Could not save the address.')}</div> : null}
              <div className="flex gap-2">
                <button className="btn-primary flex-1 py-3 text-base" disabled={busy || geo.kind === 'busy'} aria-busy={busy}>{busy ? <><Spinner /> Saving…</> : 'Save address'}</button>
                {!setup && <button type="button" className="btn-ghost py-3" onClick={() => setEditing(null)}>Cancel</button>}
              </div>
            </form>
          ) : (
            <div className="card mt-2 grid place-items-center gap-3 p-10 text-center">
              <MapPin className="h-8 w-8 text-brand-500" />
              <div className="font-bold">Add another place you order to</div>
              <button className="btn-primary" onClick={() => startEdit()}><Plus className="h-4 w-4" /> Add delivery address</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
