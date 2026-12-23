import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BadgeCheck, Flame, Plus, ShieldAlert, ShieldCheck, Star, UtensilsCrossed } from 'lucide-react';
import { SPICE, inr } from '../lib/api';
import { useAddToCart } from '../pages/Restaurant';

/** Cards that Genie shows under a reply. Built only from real Twiggy tool output (search_restaurants / get_menu / search_food_catalog). */
export interface ResultGroup {
  kind: 'dishes' | 'restaurants';
  title: string;
  items: any[];
}

const DIET_DOT: Record<string, string> = { veg: 'border-green-600 bg-green-600', egg: 'border-amber-500 bg-amber-500', nonveg: 'border-red-600 bg-red-600' };

const DIET_LABEL: Record<string, string> = { veg: 'Veg', egg: 'Egg', nonveg: 'Non-veg' };
const nice = (xs: string[]) => xs.map((x) => x.replace(/_/g, ' ')).join(', ');

function DishCard({ d }: { d: any }) {
  const { addDish, qtyOf } = useAddToCart();
  const [busy, setBusy] = useState(false);
  const [imgOk, setImgOk] = useState(true);
  const store = d.restaurant?.kind === 'store' || d.restaurant?.restaurantId === 'twiggy_mart';
  const qty = qtyOf(d.dishId);
  const unverified: string[] = d.unverifiedAllergens ?? [];
  return (
    <div data-testid="genie-dish-card" className={`flex min-w-0 flex-col rounded-xl border bg-white p-3 ${d.inCart ? 'border-brand-300 ring-1 ring-brand-200' : 'border-stone-200'}`}>
      <div className="flex items-start gap-3">
        {/* real image only when the data has one — never a stock photo */}
        {d.imageUrl && imgOk ? (
          <img src={d.imageUrl} alt={d.name} loading="lazy" onError={() => setImgOk(false)} className="h-14 w-14 shrink-0 rounded-lg object-cover" />
        ) : (
          <div aria-hidden className="grid h-14 w-14 shrink-0 place-items-center rounded-lg bg-stone-100 text-stone-400" title="No photo in the menu data"><UtensilsCrossed className="h-6 w-6" /></div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span title={d.diet} className={`inline-block h-3 w-3 shrink-0 rounded-sm border-2 ${DIET_DOT[d.diet] ?? 'border-stone-400 bg-stone-300'}`} />
            <span className="truncate text-sm font-semibold text-stone-900" title={d.name} data-testid="dish-name">{d.name}</span>
          </div>
          <div className="truncate text-xs text-stone-500">{store ? "Twiggy Mart · Twiggy's own catalogue" : d.restaurant?.name}{d.unit ? ` · ${d.unit}` : ''}</div>
          {d.inCart && <div className="mt-0.5 text-[11px] font-semibold text-brand-700">In your order</div>}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-stone-600">
        <span className="text-sm font-bold text-stone-900">{inr(d.price)}</span>
        <span>{DIET_LABEL[d.diet] ?? 'Diet unknown'}</span>
        <span className="inline-flex items-center gap-0.5"><Flame className="h-3 w-3 text-chili-500" />{SPICE[d.spiceLevel] ?? 'Spice unknown'}</span>
        {d.rating != null && <span className="inline-flex items-center gap-0.5"><Star className="h-3 w-3 fill-amber-400 text-amber-400" />{d.rating}</span>}
        {d.etaMinutes != null && <span>~{d.etaMinutes} min</span>}
        {!d.available && <span className="rounded bg-stone-100 px-1.5 py-0.5 font-medium text-stone-600">{d.availability === 'out_of_stock' ? 'Out of stock' : 'Closed now'}</span>}
      </div>
      <div className="mt-1.5 space-y-0.5 text-[11px] leading-snug" data-testid="dish-allergens">
        {(d.allergenContains ?? []).length > 0 && <div className="text-red-700">Contains: {nice(d.allergenContains)}</div>}
        {unverified.length > 0 && <div className="inline-flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800"><ShieldAlert className="h-3 w-3" />Not verified: {nice(unverified)}</div>}
        {(d.allergenFree ?? []).length > 0 && <div className="inline-flex items-center gap-1 text-green-700"><ShieldCheck className="h-3 w-3" />Verified free of: {nice(d.allergenFree)}</div>}
        {!(d.allergenContains ?? []).length && !unverified.length && !(d.allergenFree ?? []).length && <div className="text-stone-500">Allergen data: {d.allergenSource === 'official' ? 'declared' : 'not verified by the restaurant'}</div>}
      </div>
      <button
        type="button"
        disabled={!d.available || busy}
        aria-label={`Add ${d.name} to cart`}
        onClick={async () => {
          setBusy(true);
          try { await addDish({ ...d, restaurantId: d.restaurant?.restaurantId }); } catch { /* toast shown */ } finally { setBusy(false); }
        }}
        className="btn-ghost mt-2 w-full justify-center py-1.5 text-sm disabled:opacity-50"
      >
        <Plus className="h-4 w-4" /> {qty ? `Add another (${qty} in cart)` : 'Add to cart'}
      </button>
    </div>
  );
}

/** A Twiggy partner restaurant (orderable): its best matching dishes can be added right here. */
function RestaurantCard({ r }: { r: any }) {
  return (
    <div data-testid="genie-restaurant-card" className="min-w-0 rounded-xl border border-brand-200 bg-white p-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-stone-900" title={r.name}>{r.name}</div>
          <div className="truncate text-xs text-stone-500">{[r.locality || r.city, ...(r.cuisines ?? [])].filter(Boolean).join(' · ')}</div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700"><BadgeCheck className="h-3 w-3" />Twiggy partner</span>
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-2 text-xs text-stone-600">
        {r.rating != null ? <span className="inline-flex items-center gap-0.5"><Star className="h-3 w-3 fill-amber-400 text-amber-400" />{r.rating}</span> : <span>Not rated</span>}
        {r.distanceKm != null && <span>{r.distanceKm} km</span>}
        {r.etaMinutes != null && <span>~{r.etaMinutes} min</span>}
        {!r.isOpen && <span className="font-medium text-stone-500">Closed now</span>}
      </div>
      {(r.dishes ?? []).length > 0 && <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">{r.dishes.map((d: any) => <DishCard key={d.dishId} d={d} />)}</div>}
      <Link to={`/restaurants/${r.restaurantId}/menu`} className="mt-2 inline-block text-xs font-semibold text-brand-700">View full menu →</Link>
    </div>
  );
}


export default function GenieResults({ groups }: { groups?: ResultGroup[] }) {
  if (!groups?.length) return null;
  return (
    <div className="mt-2 space-y-2">
      {groups.map((g, gi) => (
        <div key={gi}>
          <div className="mb-1 text-xs font-medium text-stone-500">{g.title}</div>
          <div className={`grid grid-cols-1 gap-2 ${g.kind === 'restaurants' ? '' : 'sm:grid-cols-2'}`}>
            {g.kind === 'dishes' ? g.items.map((d) => <DishCard key={d.dishId} d={d} />) : g.items.map((r) => <RestaurantCard key={r.restaurantId} r={r} />)}
          </div>
        </div>
      ))}
    </div>
  );
}
