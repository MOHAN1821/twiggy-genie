import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Search, Trash2, Users } from 'lucide-react';
import { DietBadge, ErrorBox, SpiceBadge, Spinner } from '../components/ui';
import { api, inr } from '../lib/api';
import { useCart } from '../lib/cart';

export default function GroupPage() {
  const { token } = useParams();
  const { refresh } = useCart();
  const [g, setG] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const load = async (query = q) => {
    try {
      setG((await api(`/api/group/${token}${query ? `?query=${encodeURIComponent(query)}` : ''}`)).group);
    } catch (e) {
      setErr(e);
    }
  };
  useEffect(() => {
    void load('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  const act = async (id: string, fn: () => Promise<any>) => {
    setErr(null);
    setBusy(id);
    try {
      setG((await fn()).group);
      if (g?.isOwner) await refresh();
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  };
  if (!g) return <div className="p-8">{err ? <><ErrorBox error={err} /><Link to="/genie" className="btn-ghost mt-3">Go to Genie</Link></> : <Spinner className="h-6 w-6 text-brand-500" />}</div>;
  return (
    <div className="mx-auto max-w-5xl p-4 md:p-8">
      <div className="mb-5 flex items-start gap-3">
        <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-gradient-to-br from-brand-500 to-chili-500 text-white"><Users className="h-6 w-6" /></div>
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight">{g.isOwner ? 'Your group order' : `${g.ownerName}'s group order`}</h1>
          <p className="text-sm text-stone-500">From <b>{g.restaurant.name}</b> · {g.restaurant.locality}, {g.restaurant.city}. {g.note}</p>
        </div>
      </div>
      <ErrorBox error={err} />
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <form onSubmit={(e) => { e.preventDefault(); void load(); }} className="relative mb-3">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-stone-400" />
            <input className="input pl-9" placeholder="Search this menu" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search this menu" />
          </form>
          <div className="card divide-y divide-stone-100 px-4">
            {g.dishes.map((d: any) => {
              const blocked = d.forYou?.verdict === 'blocked' || d.safety?.verdict === 'blocked' || d.inStock === false;
              return (
                <div key={d.dishId} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <div className="flex gap-1.5"><DietBadge diet={d.diet} /><SpiceBadge level={d.spiceLevel} /></div>
                    <div className="mt-0.5 font-semibold">{d.name}</div>
                    <div className="text-xs text-stone-500">{inr(d.price)}{d.forYou?.verdict === 'blocked' ? ` · not for you: ${d.forYou.reasons.join('; ')}` : ''}</div>
                  </div>
                  <button className="btn-primary px-3 py-1.5" disabled={blocked || busy === d.dishId} onClick={() => act(d.dishId, () => api(`/api/group/${token}/items`, { body: { dishId: d.dishId, quantity: 1 } }))}>{busy === d.dishId ? <Spinner /> : 'Add'}</button>
                </div>
              );
            })}
            {!g.dishes.length && <div className="py-8 text-center text-sm text-stone-500">No dishes match.</div>}
          </div>
        </div>
        <div className="card h-fit p-4" data-testid="group-cart">
          <div className="mb-2 font-bold">In the cart ({g.itemCount})</div>
          {g.items.map((i: any) => (
            <div key={i.dishId} className="flex items-center justify-between gap-2 border-b border-stone-100 py-2 text-sm last:border-0">
              <div className="min-w-0"><div className="truncate font-semibold">{i.quantity} × {i.name}</div><div className="text-xs text-stone-400">added by {i.addedBy}</div></div>
              <button aria-label={`Remove ${i.name}`} className="rounded-lg p-1.5 text-stone-400 hover:bg-red-50 hover:text-red-600" onClick={() => act(i.dishId, () => api(`/api/group/${token}/items/${i.dishId}`, { method: 'DELETE' }))}><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
          <div className="mt-2 flex justify-between text-sm font-bold"><span>Items subtotal</span><span>{inr(g.subtotal)}</span></div>
          {g.isOwner ? <Link to="/checkout" className="btn-primary mt-3 w-full">Review &amp; place order</Link> : <p className="mt-3 text-xs text-stone-500">{g.ownerName} will review and place the order.</p>}
        </div>
      </div>
    </div>
  );
}
