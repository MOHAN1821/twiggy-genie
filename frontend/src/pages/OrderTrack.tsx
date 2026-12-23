import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, Circle, XCircle } from 'lucide-react';
import { Bill, ErrorBox, PageHeader, Spinner, StatusPill, STATUS_FLOW } from '../components/ui';
import { api, inr, streamSse } from '../lib/api';

const LABEL: Record<string, string> = { PLACED: 'Order placed', ACCEPTED: 'Restaurant accepted', PREPARING: 'Being prepared', OUT_FOR_DELIVERY: 'Out for delivery', DELIVERED: 'Delivered' };

export default function OrderTrack() {
  const { id } = useParams();
  const [o, setO] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/api/orders/${id}`).then((r) => setO(r.order)).catch(setErr);
    const ctrl = new AbortController();
    streamSse('/api/orders/stream', undefined, (type, data) => type === 'order' && data.orderId === id && setO(data), ctrl.signal).catch(() => {});
    const poll = setInterval(() => api(`/api/orders/${id}`).then((r) => setO(r.order)).catch(() => {}), 15000);
    return () => {
      ctrl.abort();
      clearInterval(poll);
    };
  }, [id]);
  if (err) return <div className="p-8"><ErrorBox error={err} /></div>;
  if (!o) return <div className="grid h-64 place-items-center"><Spinner className="h-6 w-6 text-brand-500" /></div>;
  const at = (s: string) => o.statusHistory.find((h: any) => h.status === s)?.at;
  const idx = STATUS_FLOW.indexOf(o.status);
  return (
    <div className="mx-auto max-w-2xl p-4 md:p-8">
      <PageHeader title={`Order ${o.orderId}`} subtitle={`${o.restaurant.name} · ${o.restaurant.city}`} right={<StatusPill status={o.status} />} />
      <div className="card p-5">
        {o.status === 'CANCELLED' ? (
          <div className="flex items-center gap-2 text-stone-600"><XCircle className="h-5 w-5 text-stone-400" /> Cancelled — {o.cancelledReason}</div>
        ) : (
          <>
            <div className="mb-4 text-sm text-stone-600">{o.status === 'DELIVERED' ? 'Enjoy your meal! 🎉' : <>Arriving in about <b>{o.simulatedMinutesRemaining} min</b> (simulated lifecycle)</>}</div>
            <ol className="space-y-3">
              {STATUS_FLOW.map((s, i) => (
                <li key={s} className="flex items-center gap-3">
                  {i <= idx ? <CheckCircle2 className="h-5 w-5 text-brand-500" /> : <Circle className="h-5 w-5 text-stone-300" />}
                  <div className={`flex-1 text-sm ${i <= idx ? 'font-semibold' : 'text-stone-400'}`}>{LABEL[s]}</div>
                  <div className="text-xs text-stone-400">{at(s) ? new Date(at(s)).toLocaleTimeString() : ''}</div>
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
      <div className="card mt-4 p-5">
        <div className="mb-3 space-y-1 text-sm">{o.items.map((i: any) => <div key={i.dishId} className="flex justify-between"><span>{i.quantity} × {i.name}</span><span>{inr(i.lineTotal)}</span></div>)}</div>
        <Bill pricing={o.pricing} />
        {o.kitchenQueue && o.status === 'PLACED' && (
          <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="track-queue">
            {o.kitchenQueue.state === 'processing' ? 'The kitchen is accepting your order now…' : o.kitchenQueue.state === 'queued' ? <>Waiting in the kitchen queue{o.kitchenQueue.position ? <> — position <b>{o.kitchenQueue.position}</b></> : ''}. Orders are accepted first come, first served.</> : null}
          </div>
        )}
        {o.payment && (
          <div className="mt-3 rounded-lg bg-stone-50 px-3 py-2 text-sm" data-testid="track-payment">
            Payment: <b>{({ phonepe: 'PhonePe', gpay: 'Google Pay', paytm: 'Paytm', upi_qr: 'UPI QR', cod: 'Cash on Delivery' } as Record<string, string>)[o.payment.method] ?? o.payment.method}</b> · {({ cod_due: 'pay on delivery', pending: 'waiting for payment', paid: 'paid', failed: 'failed', not_required: 'nothing charged', refunded_demo: 'refunded (demo)', refund_pending: 'refund pending' } as Record<string, string>)[o.payment.status] ?? o.payment.status}{o.payment.mode === 'demo' ? ' (demo)' : ''}
            {(o.payment.status === 'pending' || o.payment.status === 'failed') && o.status !== 'CANCELLED' && <Link to={`/orders/${o.orderId}/pay`} className="ml-2 font-semibold text-brand-700">Pay now →</Link>}
          </div>
        )}
        {o.cancellable && (
          <button className="btn-danger mt-4 w-full" disabled={busy} onClick={async () => {
            if (!window.confirm('Cancel this order?')) return;
            setBusy(true);
            try { setO((await api(`/api/orders/${o.orderId}/cancel`, { body: { reason: 'Cancelled from order page' } })).order); } catch (e) { setErr(e); } finally { setBusy(false); }
          }}>Cancel order</button>
        )}
        {!o.cancellable && o.status !== 'CANCELLED' && o.status !== 'DELIVERED' && <p className="mt-3 text-xs text-stone-400">Orders can be cancelled only before the kitchen starts preparing.</p>}
      </div>
    </div>
  );
}
