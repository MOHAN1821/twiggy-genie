import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { CheckCircle2, Clock, MapPin, Wallet } from 'lucide-react';
import { ErrorBox, Spinner } from '../components/ui';
import { api, inr } from '../lib/api';
import { useToast } from '../lib/toast';

const PAY: Record<string, string> = { cod_due: 'Pay on delivery', pending: 'Waiting for payment', paid: 'Paid', failed: 'Payment failed', not_required: 'Nothing charged', refunded_demo: 'Refunded (demo)', refund_pending: 'Refund pending' };
const METHOD: Record<string, string> = { phonepe: 'PhonePe', gpay: 'Google Pay', paytm: 'Paytm', upi_qr: 'UPI QR', cod: 'Cash on Delivery' };

/** Shown only after the server returned the created order. */
export default function OrderConfirmed() {
  const { id } = useParams();
  const { toast, toastError } = useToast();
  const [o, setO] = useState<any>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/api/orders/${id}`).then((r) => setO(r.order)).catch(setErr);
  }, [id]);
  const cancel = async () => {
    if (!window.confirm('Cancel this order?')) return;
    setBusy(true);
    try {
      const r = await api(`/api/orders/${id}/cancel`, { body: {} });
      setO(r.order);
      toast('success', 'Order cancelled');
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  if (!o) return <div className="p-8">{err ? <ErrorBox error={err} /> : <Spinner className="h-6 w-6 text-brand-500" />}</div>;
  const a = o.deliveryAddress;
  return (
    <div className="mx-auto max-w-xl p-4 md:p-8" data-testid="order-confirmed">
      <div className="card overflow-hidden">
        <div className={`p-6 text-center ${o.status === 'CANCELLED' ? 'bg-stone-100' : 'bg-gradient-to-br from-green-50 to-emerald-100'}`}>
          <CheckCircle2 className={`mx-auto h-12 w-12 ${o.status === 'CANCELLED' ? 'text-stone-400' : 'text-green-600'}`} />
          <h1 className="mt-2 text-2xl font-extrabold">{o.status === 'CANCELLED' ? 'Order cancelled' : 'Order placed!'}</h1>
          <div className="mt-1 font-mono text-sm text-stone-600" data-testid="order-id">{o.orderId}</div>
        </div>
        <div className="space-y-4 p-5 text-sm">
          <div>
            <div className="font-bold">{o.restaurant.name}</div>
            <div className="mt-1 space-y-0.5">{o.items.map((i: any) => <div key={i.dishId} className="flex justify-between"><span>{i.quantity} × {i.name}</span><span>{inr(i.lineTotal)}</span></div>)}</div>
            <div className="mt-2 flex justify-between border-t border-stone-100 pt-2 font-extrabold"><span>Total</span><span>{inr(o.pricing.total)}</span></div>
          </div>
          <div className="flex items-start gap-2"><Wallet className="mt-0.5 h-4 w-4 text-stone-400" /><div><b>{METHOD[o.payment.method] ?? o.payment.method}</b> · {PAY[o.payment.status] ?? o.payment.status}{o.payment.mode === 'demo' ? ' (demo)' : ''}{o.payment.reference ? <span className="text-stone-400"> · ref {o.payment.reference}</span> : null}{o.payment.note ? <div className="text-xs text-stone-500">{o.payment.note}</div> : null}</div></div>
          {a && <div className="flex items-start gap-2"><MapPin className="mt-0.5 h-4 w-4 text-stone-400" /><div><b>{a.label}</b><div className="text-stone-600">{[a.line1, a.landmark && `Near ${a.landmark}`, [a.locality, a.city].filter(Boolean).join(', '), [a.state, a.pincode].filter(Boolean).join(' – ')].filter(Boolean).join(' · ')}</div>{a.instructions && <div className="text-xs text-stone-500">Note: {a.instructions}</div>}</div></div>}
          <div className="flex items-center gap-2"><Clock className="h-4 w-4 text-stone-400" /> Status <b>{o.status.replace(/_/g, ' ')}</b>{o.status !== 'CANCELLED' && o.status !== 'DELIVERED' ? <> · arriving in ~{o.simulatedMinutesRemaining} min (approx.)</> : null}</div>
          {o.payment.status === 'pending' || o.payment.status === 'failed' ? <Link to={`/orders/${o.orderId}/pay`} className="btn-primary w-full">Complete payment</Link> : null}
          <div className="flex gap-2">
            <Link to={`/orders/${o.orderId}`} className="btn-primary flex-1">Track order</Link>
            {o.cancellable && <button className="btn-ghost flex-1 text-red-600" disabled={busy} onClick={() => void cancel()}>{busy ? <Spinner /> : 'Cancel order'}</button>}
          </div>
          {!o.cancellable && o.status !== 'CANCELLED' && <p className="text-center text-xs text-stone-400">Cancellation is only possible before the kitchen starts preparing.</p>}
        </div>
      </div>
    </div>
  );
}
