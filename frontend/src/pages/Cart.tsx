import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, Clock, Copy, Minus, Plus, ShoppingBag, Trash2, Users } from 'lucide-react';
import { Bill, DietBadge, Empty, ErrorBox, PageHeader, SafetyBadge, SpiceBadge } from '../components/ui';
import { api, distanceLabel, etaLabel, inr } from '../lib/api';
import { useCart } from '../lib/cart';

export default function CartPage() {
  const { cart, add, setCart } = useCart();
  const nav = useNavigate();
  const [err, setErr] = useState<unknown>(null);
  const setQty = async (dishId: string, q: number) => {
    setErr(null);
    try {
      await add(dishId, q, { mode: 'set' });
    } catch (e) {
      setErr(e);
    }
  };
  if (!cart?.items?.length)
    return (
      <div className="mx-auto max-w-3xl p-4 md:p-8">
        <PageHeader title="Your cart" />
        <Empty icon={<ShoppingBag className="h-8 w-8" />} title="Your cart is empty">Ask <Link className="font-semibold text-brand-600" to="/genie">Genie</Link> or <Link className="font-semibold text-brand-600" to="/discover">browse restaurants</Link>.</Empty>
      </div>
    );
  return (
    <div className="mx-auto max-w-3xl p-4 md:p-8">
      <PageHeader title="Your cart" subtitle={<>From <Link className="font-semibold text-brand-600" to={`/restaurants/${cart.restaurant?.restaurantId}`}>{cart.restaurant?.name}</Link> · {cart.restaurant?.locality}</>} right={<button className="btn-danger" onClick={async () => { try { setCart((await api('/api/cart', { method: 'DELETE' })).cart); } catch (e) { setErr(e); } }}><Trash2 className="h-4 w-4" /> Clear</button>} />
      <ErrorBox error={err} />
      {cart.warnings.length > 0 && <div className="mb-3 space-y-1">{cart.warnings.map((w) => <div key={w} className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">{w}</div>)}</div>}
      <div className="card divide-y divide-stone-100">
        {cart.items.map((i) => (
          <div key={i.dishId} className="flex items-center justify-between gap-3 p-4">
            <div className="min-w-0">
              <div className="flex gap-1.5"><DietBadge diet={i.diet} /><SpiceBadge level={i.spiceLevel} /></div>
              <div className="mt-1 font-semibold">{i.name}</div>
              <div className="text-xs text-stone-500">{inr(i.unitPrice)} each{i.addedBy ? <span className="ml-1 font-semibold text-brand-700">· added by {i.addedBy}</span> : null}</div>
              <div className="mt-1"><SafetyBadge safety={i.safety} /></div>
            </div>
            <div className="flex items-center gap-3">
              <div className="flex items-center rounded-xl border border-stone-200">
                <button className="p-2 hover:bg-stone-50" onClick={() => setQty(i.dishId, i.quantity - 1)}><Minus className="h-4 w-4" /></button>
                <span className="w-8 text-center text-sm font-bold">{i.quantity}</span>
                <button className="p-2 hover:bg-stone-50" onClick={() => setQty(i.dishId, i.quantity + 1)}><Plus className="h-4 w-4" /></button>
              </div>
              <div className="w-20 text-right font-bold">{inr(i.lineTotal)}</div>
              <button className="rounded-lg p-2 text-stone-400 hover:bg-red-50 hover:text-red-600" title={`Remove ${i.name}`} aria-label={`Remove ${i.name}`} onClick={() => setQty(i.dishId, 0)}><Trash2 className="h-4 w-4" /></button>
            </div>
          </div>
        ))}
      </div>
      <GroupInvite />
      <div className="card mt-4 p-4">
        <Bill pricing={cart.pricing} compact />
        <div className="mt-2 flex items-center gap-1 text-xs text-stone-500"><Clock className="h-3.5 w-3.5" /> Estimated delivery {etaLabel(cart.etaMinutes, cart.distanceMethod)}{distanceLabel(cart.distanceKm, cart.distanceMethod) ? ` · ${distanceLabel(cart.distanceKm, cart.distanceMethod)}` : ''}</div>
        <button className="btn-primary mt-4 w-full py-3" onClick={() => nav('/checkout')}>Review order</button>
        <p className="mt-2 text-center text-xs text-stone-400">The final amount is calculated by the server at preview time.</p>
      </div>
    </div>
  );
}

/** Group order: share a link so signed-in friends can add dishes from the same restaurant. */
function GroupInvite() {
  const { cart, refresh } = useCart();
  const [err, setErr] = useState<unknown>(null);
  const [copied, setCopied] = useState(false);
  const share = cart?.groupShare;
  const link = share ? `${window.location.origin}/group/${share.token}` : '';
  const create = async () => {
    setErr(null);
    try {
      await api('/api/cart/share', { method: 'POST' });
      await refresh();
    } catch (e) {
      setErr(e);
    }
  };
  return (
    <div className="card mt-4 p-4" data-testid="group-invite">
      <div className="flex items-center gap-2 font-bold"><Users className="h-4 w-4 text-brand-600" /> Group order</div>
      <ErrorBox error={err} />
      {share ? (
        <div className="mt-2 space-y-2">
          <div className="flex gap-2">
            <input readOnly aria-label="Group order link" className="input text-xs" value={link} onFocus={(e) => e.target.select()} />
            <button className="btn-ghost shrink-0" onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* clipboard blocked — the field is selectable */ } }}>{copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? 'Copied' : 'Copy'}</button>
          </div>
          <div className="flex items-center justify-between text-xs text-stone-500"><span>Friends sign in and add dishes. You review and place the order.</span><button className="font-semibold text-red-600" onClick={async () => { await api('/api/cart/share', { method: 'DELETE' }); await refresh(); }}>Stop sharing</button></div>
        </div>
      ) : (
        <div className="mt-1 flex items-center justify-between gap-3 text-sm text-stone-500"><span>Let friends add their dishes to this cart.</span><button className="btn-ghost shrink-0" onClick={create}>Invite friends</button></div>
      )}
    </div>
  );
}
