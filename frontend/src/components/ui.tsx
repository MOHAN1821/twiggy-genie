import { useEffect, useState, type ReactNode } from 'react';
import { AlertTriangle, Flame, Leaf, Loader2, ShieldAlert, ShieldCheck, Star } from 'lucide-react';
import { ApiError, SPICE, api, inr } from '../lib/api';

export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2">
      <div className="grid h-9 w-9 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-chili-600 text-lg font-extrabold text-white shadow-sm">T</div>
      {!compact && (
        <div className="leading-tight">
          <div className="text-lg font-extrabold tracking-tight">
            Twiggy <span className="bg-gradient-to-r from-brand-500 to-chili-500 bg-clip-text text-transparent">+ Genie</span>
          </div>
          <div className="text-[10px] font-semibold uppercase tracking-widest text-stone-400">AI-first food ordering</div>
        </div>
      )}
    </div>
  );
}

export const Spinner = ({ className = '' }: { className?: string }) => <Loader2 className={`h-4 w-4 animate-spin ${className}`} />;

export function PageHeader({ title, subtitle, right }: { title: string; subtitle?: ReactNode; right?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-extrabold tracking-tight md:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-stone-500">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

export function ErrorBox({ error }: { error: unknown }) {
  if (!error) return null;
  const msg = error instanceof ApiError ? error.message : error instanceof Error ? error.message : String(error);
  const code = error instanceof ApiError ? error.code : null;
  return (
    <div className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <div>
        {msg}
        {code && <span className="ml-2 font-mono text-[11px] text-red-500">{code}</span>}
      </div>
    </div>
  );
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="card grid place-items-center gap-2 px-6 py-14 text-center">
      <div className="text-brand-500">{icon}</div>
      <div className="text-lg font-bold">{title}</div>
      <div className="max-w-md text-sm text-stone-500">{children}</div>
    </div>
  );
}

export function DietBadge({ diet }: { diet: string | null | undefined }) {
  if (!diet) return null;
  const map: Record<string, string> = { veg: 'border-green-600 text-green-700', egg: 'border-amber-500 text-amber-700', nonveg: 'border-red-600 text-red-700', unknown: 'border-stone-400 text-stone-500' };
  const label: Record<string, string> = { veg: 'Veg', egg: 'Egg', nonveg: 'Non-veg', unknown: 'Diet unknown' };
  return (
    <span className={`chip border bg-white ${map[diet] ?? map.unknown}`}>
      {diet === 'veg' ? <Leaf className="h-3 w-3" /> : <span className="h-2 w-2 rounded-full bg-current" />}
      {label[diet] ?? diet}
    </span>
  );
}

export function SpiceBadge({ level }: { level: number | null | undefined }) {
  if (level === null || level === undefined) return null;
  return (
    <span className="chip bg-orange-50 text-orange-700" title={SPICE[level]}>
      {level === 0 ? 'Not spicy' : Array.from({ length: level }).map((_, i) => <Flame key={i} className="h-3 w-3" />)}
    </span>
  );
}

export function Rating({ value, count }: { value: number | null | undefined; count?: number }) {
  if (value === null || value === undefined) return <span className="chip bg-stone-100 text-stone-500">Not rated</span>;
  return (
    <span className="chip bg-green-600 text-white">
      <Star className="h-3 w-3 fill-current" /> {value.toFixed(1)}
      {count ? <span className="opacity-80">({count})</span> : null}
    </span>
  );
}

export function SafetyBadge({ safety }: { safety?: { verdict: string; unverifiedAllergens?: string[]; reasons?: string[] } | null }) {
  if (!safety) return null;
  if (safety.verdict === 'safe') return <span className="chip bg-green-50 text-green-700"><ShieldCheck className="h-3 w-3" /> Fits your profile</span>;
  if (safety.verdict === 'unverified')
    return (
      <span className="chip bg-amber-50 text-amber-800" title="Allergen data is not verified by the restaurant">
        <ShieldAlert className="h-3 w-3" /> {safety.unverifiedAllergens?.join(', ')} unverified
      </span>
    );
  return (
    <span className="chip bg-red-50 text-red-700" title={safety.reasons?.join('; ')}>
      <ShieldAlert className="h-3 w-3" /> Not for you
    </span>
  );
}

export function DishRow({ dish, onAdd, onQty, qty = 0, compact = false }: { dish: any; onAdd?: (d: any) => Promise<void>; onQty?: (d: any, q: number) => Promise<void>; qty?: number; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const blocked = dish.safety?.verdict === 'blocked';
  const unavailable = dish.inStock === false;
  const run = async (fn: () => Promise<void>) => {
    if (busy) return; // no double submits
    setBusy(true);
    try {
      await fn();
    } catch {
      /* the caller shows a toast */
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={`flex items-start justify-between gap-3 py-3 ${blocked || unavailable ? 'opacity-60' : ''}`} data-testid="dish-row">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-1.5">
          <DietBadge diet={dish.diet} />
          {dish.jain === 'yes' && <span className="chip bg-emerald-50 text-emerald-700">Jain</span>}
          <SpiceBadge level={dish.spiceLevel} />
          {unavailable && <span className="chip bg-stone-200 text-stone-600">Out of stock</span>}
        </div>
        <div className="mt-1 font-semibold leading-snug">{dish.name}</div>
        {dish.description && !compact && <div className="mt-0.5 line-clamp-2 text-xs text-stone-500">{dish.description}</div>}
        {!compact && <div className="text-xs text-stone-500">{dish.unit ? <b className="font-semibold text-stone-700">{dish.unit} · </b> : null}{dish.category}{dish.prepTimeMinutes ? ` · prep ~${dish.prepTimeMinutes} min` : ''}{dish.etaMinutes ? ` · arrives ~${dish.etaMinutes} min (approx.)` : ''}</div>}
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <SafetyBadge safety={dish.safety} />
          {dish.allergenDeclarations?.length > 0 && <span className="chip bg-stone-100 text-stone-600">Contains/may contain: {dish.allergenDeclarations.join(', ')}</span>}
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-2">
        <div className="font-bold">{inr(dish.price)}</div>
        {onAdd && qty > 0 && onQty ? (
          <div className="flex items-center rounded-xl border border-brand-300 bg-brand-50 text-brand-700" aria-label={`${dish.name} quantity`}>
            <button aria-label={`Remove one ${dish.name}`} className="px-2.5 py-1.5 font-bold disabled:opacity-50" disabled={busy} onClick={() => run(() => onQty(dish, qty - 1))}>−</button>
            <span className="min-w-6 text-center text-sm font-bold" data-testid="dish-qty">{busy ? <Spinner /> : qty}</span>
            <button aria-label={`Add one more ${dish.name}`} className="px-2.5 py-1.5 font-bold disabled:opacity-50" disabled={busy || qty >= 20} onClick={() => run(() => onQty(dish, qty + 1))}>+</button>
          </div>
        ) : onAdd ? (
          <button className="btn-primary px-3 py-1.5" aria-label={`Add ${dish.name} to cart`} disabled={busy || blocked || unavailable} title={blocked ? 'Not allowed for your diet/allergies' : unavailable ? 'Out of stock' : undefined} onClick={() => run(() => onAdd(dish))}>
            {busy ? <Spinner /> : 'Add'}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** Minimal, safe markdown: **bold**, _italic_, bullets and line breaks. No HTML injection possible. */
export function RichText({ text, streaming }: { text: string; streaming?: boolean }) {
  const lines = text.split('\n');
  const inline = (s: string, k: string) =>
    s.split(/(\*\*[^*]+\*\*|_[^_]+_)/g).map((part, i) =>
      part.startsWith('**') && part.endsWith('**') ? <strong key={`${k}-${i}`}>{part.slice(2, -2)}</strong> : part.startsWith('_') && part.endsWith('_') && part.length > 2 ? <em key={`${k}-${i}`} className="text-stone-500">{part.slice(1, -1)}</em> : <span key={`${k}-${i}`}>{part}</span>,
    );
  return (
    <div className={`space-y-1 text-[15px] leading-relaxed ${streaming ? 'caret' : ''}`}>
      {lines.map((l, i) =>
        l.trim() === '' ? <div key={i} className="h-1.5" /> : /^\s*[•\-*]\s/.test(l) ? <div key={i} className="flex gap-2 pl-1"><span className="text-brand-500">•</span><span>{inline(l.replace(/^\s*[•\-*]\s/, ''), `l${i}`)}</span></div> : <p key={i}>{inline(l, `l${i}`)}</p>,
      )}
    </div>
  );
}

export function Bill({ pricing, compact = false }: { pricing: any; compact?: boolean }) {
  if (!pricing) return null;
  const rows: Array<[string, number]> = [
    ['Item total', pricing.subtotal],
    ['GST (5%)', pricing.gst],
    ['Delivery fee', pricing.deliveryFee],
    ['Platform fee', pricing.platformFee],
    ['Packaging', pricing.packagingFee],
  ];
  return (
    <div className={`space-y-1 text-sm ${compact ? '' : 'rounded-xl bg-stone-50 p-3'}`}>
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between text-stone-600">
          <span>{k}</span>
          <span>{inr(v)}</span>
        </div>
      ))}
      <div className="flex justify-between border-t border-stone-200 pt-1.5 text-base font-extrabold">
        <span>To pay</span>
        <span>{inr(pricing.total)}</span>
      </div>
    </div>
  );
}

export const STATUS_FLOW = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
export function StatusPill({ status }: { status: string }) {
  const color: Record<string, string> = {
    PLACED: 'bg-sky-50 text-sky-700', ACCEPTED: 'bg-indigo-50 text-indigo-700', PREPARING: 'bg-amber-50 text-amber-800', OUT_FOR_DELIVERY: 'bg-orange-50 text-orange-700', DELIVERED: 'bg-green-50 text-green-700', CANCELLED: 'bg-stone-100 text-stone-500',
  };
  return <span className={`chip ${color[status] ?? 'bg-stone-100'}`}>{status.replace(/_/g, ' ')}</span>;
}

/**
 * City picker: lists cities that exist in the database (GET /api/meta/cities) plus "Other city…" so any
 * city can be entered. Cities without data are allowed — search then shows an honest empty state.
 */
export function CitySelect({ value, onChange, compact = false, id }: { value: string; onChange: (city: string) => void; compact?: boolean; id?: string }) {
  const [cities, setCities] = useState<string[]>([]);
  const [other, setOther] = useState(false);
  useEffect(() => {
    api('/api/meta/cities').then((r) => setCities(r.cities.map((c: any) => c.city))).catch(() => setCities([]));
  }, []);
  const known = !value || cities.some((c) => c.toLowerCase() === value.toLowerCase());
  const showText = other || (!known && cities.length > 0);
  return (
    <div className={compact ? 'flex items-center gap-1' : 'space-y-2'}>
      <select
        id={id}
        aria-label="City"
        className={compact ? 'rounded-lg border border-stone-200 bg-white px-2 py-1 text-xs font-semibold' : 'input'}
        value={showText ? '__other' : value}
        onChange={(e) => {
          if (e.target.value === '__other') {
            setOther(true);
            onChange('');
          } else {
            setOther(false);
            onChange(e.target.value);
          }
        }}
      >
        <option value="">Select city…</option>
        {cities.map((c) => <option key={c} value={c}>{c}</option>)}
        <option value="__other">Other city…</option>
      </select>
      {showText && <input className={compact ? 'w-28 rounded-lg border border-stone-200 px-2 py-1 text-xs' : 'input'} autoComplete="off" placeholder="Type your city" value={value} onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}
