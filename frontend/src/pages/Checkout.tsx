import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, Clock, ShieldCheck } from 'lucide-react';
import { Bill, ErrorBox, PageHeader, Spinner } from '../components/ui';
import { api, distanceLabel, etaLabel, inr } from '../lib/api';
import { addressLines, selectedAddress, useAuth } from '../lib/auth';
import { useCart } from '../lib/cart';
import { useToast } from '../lib/toast';

/** Order confirmation page: server preview -> explicit confirmation -> place order with the confirmation ID. */
export default function Checkout() {
  const { user } = useAuth();
  const { refresh } = useCart();
  const nav = useNavigate();
  const [budget, setBudget] = useState<number>(user?.defaultBudget ?? 500);
  const [preview, setPreview] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [ack, setAck] = useState(false);
  const [hv, setHv] = useState(false);
  const [payCfg, setPayCfg] = useState<any>(null);
  const [method, setMethod] = useState('cod');
  const placing = useRef(false);
  const { toast, toastError } = useToast();
  useEffect(() => {
    api('/api/orders/payments/config').then(setPayCfg).catch(() => setPayCfg(null));
  }, []);

  const load = async () => {
    setBusy(true);
    setErr(null);
    setAck(false);
    setHv(false);
    try {
      setPreview((await api('/api/orders/preview', { body: { budget: Number(budget) } })).preview);
    } catch (e) {
      setErr(e);
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const place = async () => {
    if (placing.current) return; // one click = one order (the confirmation ID is single-use on the server too)
    placing.current = true;
    setBusy(true);
    setErr(null);
    try {
      const r = await api('/api/orders', { body: { confirmationId: preview.confirmationId, paymentMethod: method, highValueConfirmed: preview.requiresHighValueConfirmation ? hv : undefined, acknowledgeUnverifiedAllergens: preview.requiresAllergenAcknowledgement ? ack : undefined } });
      await refresh();
      if (method === 'cod') {
        toast('success', `Order ${r.order.orderId} placed`);
        nav(`/orders/${r.order.orderId}/confirmed`, { replace: true });
      } else {
        toast('info', 'Order created — complete the payment');
        nav(`/orders/${r.order.orderId}/pay`, { replace: true });
      }
    } catch (e) {
      setErr(e);
      toastError(e, "Couldn't place the order");
      placing.current = false;
    } finally {
      setBusy(false);
    }
  };

  const ready = preview?.ok && (!preview.requiresAllergenAcknowledgement || ack) && (!preview.requiresHighValueConfirmation || hv);
  return (
    <div className="mx-auto max-w-2xl p-4 md:p-8">
      <PageHeader title="Confirm your order" subtitle="Review everything — nothing is ordered until you confirm." />
      <div className="card mb-4 flex items-end gap-2 p-4">
        <div className="flex-1"><label className="label">Budget for this order (incl. taxes & fees)</label><input className="input" type="number" min={0} value={budget} onChange={(e) => setBudget(Number(e.target.value))} /></div>
        <button className="btn-ghost" onClick={load} disabled={busy}>Recalculate</button>
      </div>
      <ErrorBox error={err} />
      {busy && !preview && <div className="grid h-40 place-items-center"><Spinner className="h-6 w-6 text-brand-500" /></div>}
      {preview && (
        <div className="card p-5">
          <div className="text-lg font-extrabold">{preview.restaurant.name}</div>
          <div className="text-sm text-stone-500">{[preview.restaurant.locality, preview.restaurant.city].filter(Boolean).join(', ')}</div>
          {preview.restaurant.restaurantId === 'twiggy_mart' && (
            <div className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-900" data-testid="checkout-store">Twiggy Mart is Twiggy's own catalogue. Your order joins Twiggy's order queue and is processed first come, first served.</div>
          )}
          <div className="my-4 space-y-1.5 text-sm">{preview.items.map((i: any) => <div key={i.dishId} className="flex justify-between gap-3"><span>{i.quantity} × {i.name}</span><span>{inr(i.lineTotal)}</span></div>)}</div>
          <Bill pricing={preview.pricing} />
          {selectedAddress(user) && (
            <div className="mt-4 rounded-xl border border-stone-200 p-3 text-sm" data-testid="checkout-address">
              <div className="mb-1 flex items-center justify-between"><span className="font-bold">Deliver to {selectedAddress(user)!.label}</span><Link to="/addresses" className="text-xs font-semibold text-brand-700">Change</Link></div>
              {addressLines(selectedAddress(user)!).map((l, i) => <div key={i} className="text-stone-600">{l}</div>)}
              {!selectedAddress(user)!.house && <div className="mt-1 text-xs text-amber-700">No house / flat number on this location. <Link to="/addresses" className="font-semibold underline">Add one</Link> so a rider could find you.</div>}
            </div>
          )}
          <div className="mt-3 flex items-center gap-1 text-sm text-stone-600"><Clock className="h-4 w-4" /> Arrives in {etaLabel(preview.etaMinutes, preview.distanceMethod)}{distanceLabel(preview.distanceKm, preview.distanceMethod) ? ` · ${distanceLabel(preview.distanceKm, preview.distanceMethod)}` : ''}</div>
          {preview.violations.length > 0 && (
            <div className="mt-4 space-y-1.5">
              {preview.violations.map((v: any) => <div key={v.code + v.message} className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />{v.message}</div>)}
              <Link to="/cart" className="inline-block text-sm font-semibold text-brand-600">Edit cart →</Link>
            </div>
          )}
          {preview.ok && (
            <div className="mt-4 space-y-2">
              {preview.requiresAllergenAcknowledgement && (
                <label className="flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                  <input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                  <span>Allergen information for {preview.unverifiedAllergenDishes.map((u: any) => `${u.name} (${u.allergens.join(', ')})`).join('; ')} is <b>not verified</b> by the restaurant. I understand and accept this risk.</span>
                </label>
              )}
              {preview.requiresHighValueConfirmation && (
                <label className="flex items-start gap-2 rounded-lg bg-orange-50 p-3 text-sm text-orange-900">
                  <input type="checkbox" className="mt-1" checked={hv} onChange={(e) => setHv(e.target.checked)} />
                  <span>This order is above ₹{preview.highValueThreshold}. I confirm I want to spend <b>{inr(preview.pricing.total)}</b>.</span>
                </label>
              )}
              <fieldset className="rounded-xl border border-stone-200 p-3" data-testid="payment-methods">
                <legend className="px-1 text-sm font-bold">Payment method</legend>
                {payCfg?.mode === 'demo' && <div className="mb-2 rounded-lg bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900">DEMO PAYMENT MODE — online payments are simulated. No real money is transferred.</div>}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {(payCfg?.methods ?? [{ id: 'cod', label: 'Cash on Delivery', available: true }]).map((m: any) => (
                    <label key={m.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${method === m.id ? 'border-brand-400 bg-brand-50 font-semibold text-brand-800' : 'border-stone-200'} ${!m.available ? 'cursor-not-allowed opacity-50' : ''}`}>
                      <input type="radio" name="pay" value={m.id} disabled={!m.available} checked={method === m.id} onChange={() => setMethod(m.id)} />
                      {m.label}{m.simulated && payCfg?.mode === 'demo' ? <span className="text-[10px] font-bold text-amber-700">DEMO</span> : null}
                    </label>
                  ))}
                </div>
                {payCfg?.mode === 'cod_only' && <p className="mt-2 text-xs text-stone-500">Online payment isn't configured on this server, so only Cash on Delivery is available.</p>}
              </fieldset>
              <button className="btn-primary w-full py-3 text-base" disabled={!ready || busy} onClick={place}>{busy ? <Spinner /> : <>{method === 'cod' ? 'Place order' : 'Place order & pay'} · {inr(preview.pricing.total)}</>}</button>
              <p className="flex items-center justify-center gap-1 text-xs text-stone-400"><ShieldCheck className="h-3.5 w-3.5" /> Confirmation {preview.confirmationId} · valid until {new Date(preview.expiresAt).toLocaleTimeString()}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
