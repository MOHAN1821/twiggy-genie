import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Clock, Database, MapPin } from 'lucide-react';
import { DishRow, ErrorBox, Rating, Spinner } from '../components/ui';
import { ApiError, api, distanceLabel, etaLabel } from '../lib/api';
import { useCart } from '../lib/cart';
import { useToast } from '../lib/toast';

export function useAddToCart() {
  const { add, cart } = useCart();
  const { toast, toastError } = useToast();
  const [err, setErr] = useState<unknown>(null);
  /** Add one portion. Errors (diet/allergy block, closed, out of stock…) are shown right away as a toast. */
  const addDish = async (d: any) => {
    setErr(null);
    // Ask before switching restaurants (a cart holds one restaurant) instead of letting the API reject it.
    const other = cart?.items?.length && cart.restaurant && d.restaurantId && cart.restaurant.restaurantId !== d.restaurantId;
    if (other && !window.confirm(`Your cart has items from ${cart!.restaurant!.name}. Start a new cart with this restaurant?`)) return;
    try {
      const c = await add(d.dishId, 1, { replaceCart: !!other });
      const q = c.items.find((i) => i.dishId === d.dishId)?.quantity ?? 1;
      toast('success', `Added ${d.name} to cart${q > 1 ? ` (×${q})` : ''} · ${c.itemCount} item${c.itemCount === 1 ? '' : 's'}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'CART_RESTAURANT_CONFLICT' && window.confirm('Your cart has items from another restaurant. Start a new cart?')) {
        await add(d.dishId, 1, { replaceCart: true });
        toast('success', `Started a new cart with ${d.name}`);
      } else {
        setErr(e);
        toastError(e, "Couldn't add to cart");
        throw e;
      }
    }
  };
  /** Set the quantity of a dish already in the cart (0 removes it). */
  const setQty = async (d: any, q: number) => {
    try {
      await add(d.dishId, q, { mode: 'set' });
      toast(q ? 'info' : 'success', q ? `${d.name}: ${q} in cart` : `Removed ${d.name}`);
    } catch (e) {
      toastError(e, "Couldn't update the cart");
    }
  };
  const qtyOf = (dishId: string) => cart?.items?.find((i) => i.dishId === dishId)?.quantity ?? 0;
  return { addDish, setQty, qtyOf, err };
}

export default function RestaurantPage() {
  const { id } = useParams();
  const [r, setR] = useState<any>(null);
  const [menu, setMenu] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const { addDish, setQty, qtyOf, err: addErr } = useAddToCart();
  useEffect(() => {
    api(`/api/restaurants/${id}`).then((x) => setR(x.restaurant)).catch(setErr);
    api(`/api/restaurants/${id}/menu?limit=12`).then(setMenu).catch(setErr);
  }, [id]);
  if (err) return <div className="p-8"><ErrorBox error={err} /></div>;
  if (!r) return <div className="grid h-64 place-items-center"><Spinner className="h-6 w-6 text-brand-500" /></div>;
  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8">
      <div className="card overflow-hidden">
        <div className="bg-gradient-to-br from-brand-100 via-orange-50 to-red-100 p-6">
          <h1 className="text-3xl font-extrabold tracking-tight">{r.name}</h1>
          <div className="mt-1 flex items-center gap-1 text-sm text-stone-600"><MapPin className="h-4 w-4" /> {r.locality}, {r.city}{r.state ? `, ${r.state}` : ''} · <a className="font-semibold text-brand-700 underline" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${r.name} ${r.locality} ${r.city}`)}`} target="_blank" rel="noreferrer">Find on Google Maps</a></div>
          <div className="mt-3 flex flex-wrap gap-1.5"><Rating value={r.rating} count={r.ratingCount} /><span className="chip bg-white text-stone-700" title="Preparation time + travel time"><Clock className="h-3 w-3" /> {etaLabel(r.etaMinutes, r.distanceMethod)}</span>{distanceLabel(r.distanceKm, r.distanceMethod) && <span className="chip bg-white text-stone-700">{distanceLabel(r.distanceKm, r.distanceMethod)}</span>}<span className={`chip ${r.isOpen ? 'bg-green-600 text-white' : 'bg-stone-600 text-white'}`}>{r.isOpen ? 'Open' : 'Closed'}</span>{r.vegOnly && <span className="chip bg-green-50 text-green-700">Pure veg</span>}</div>
        </div>
        <div className="grid gap-4 p-6 md:grid-cols-3">
          <div><div className="label">Cuisines</div><div className="text-sm">{r.cuisines.join(', ') || '—'}</div></div>
          <div><div className="label">Menu</div><div className="text-sm">{r.dishCount} dishes · {r.menuSections.length} sections</div></div>
          <div><div className="label">Typical dish price</div><div className="text-sm">₹{r.medianDishPrice ?? '—'}</div></div>
        </div>
        {r.provenance && (
          <div className="flex items-start gap-2 border-t border-stone-100 bg-stone-50 px-6 py-3 text-xs text-stone-500"><Database className="mt-0.5 h-3.5 w-3.5 shrink-0" /><div>Source: <a className="underline" href={r.provenance.sourceUrl} target="_blank" rel="noreferrer">{r.provenance.sourceName}</a> (commit {String(r.provenance.sourceCommit).slice(0, 7)}, {r.provenance.official ? 'official' : 'supplementary, not the official challenge dataset'}). Inferred fields: {r.provenance.inferredFields?.join(', ')}.</div></div>
        )}
      </div>
      {r.ordering === 'unavailable' && r.deliverable !== false && (
        <div className="mt-4 rounded-xl border border-stone-200 bg-stone-50 px-4 py-3 text-sm text-stone-700" data-testid="ordering-unavailable">
          Discovery only — ordering unavailable. {r.isOpen ? 'This restaurant has no verified dishes available on Twiggy.' : 'This restaurant is closed right now.'}
        </div>
      )}
      {r.deliverable === false && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <span>Browse only — this restaurant doesn't deliver to your address.</span>
          <Link to="/addresses" className="btn-ghost bg-white text-xs">Change location</Link>
        </div>
      )}
      <div className="mt-6 flex items-center justify-between"><h2 className="text-xl font-extrabold">Popular for you</h2><Link to={`/restaurants/${id}/menu`} className="btn-ghost">Full menu →</Link></div>
      <ErrorBox error={addErr} />
      <div className="card mt-3 divide-y divide-stone-100 px-4">
        {menu?.dishes?.map((d: any) => <DishRow key={d.dishId} dish={d} qty={qtyOf(d.dishId)} onQty={setQty} onAdd={r.isOpen && r.deliverable !== false && r.ordering !== 'unavailable' ? addDish : undefined} />)}
        {menu && !menu.dishes.length && <div className="py-8 text-center text-sm text-stone-500">No dishes here fit your profile.</div>}
      </div>
      {menu?.hiddenForSafety > 0 && <p className="mt-2 text-xs text-stone-500">{menu.hiddenForSafety} dishes hidden because they conflict with your diet/allergy profile.</p>}
    </div>
  );
}
