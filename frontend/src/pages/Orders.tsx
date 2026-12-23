import { useEffect, useState } from 'react';
import { streamSse } from '../lib/api';
import { Link } from 'react-router-dom';
import { Receipt } from 'lucide-react';
import { Empty, ErrorBox, PageHeader, Spinner, StatusPill } from '../components/ui';
import { api, inr } from '../lib/api';

export default function Orders() {
  const [orders, setOrders] = useState<any[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    api('/api/orders?limit=50').then((r) => setOrders(r.orders)).catch(setErr);
    // G3: live status changes pushed over SSE
    const ctrl = new AbortController();
    streamSse('/api/orders/stream', undefined, (type, data) => type === 'order' && setOrders((xs) => (xs ? (xs.some((x) => x.orderId === data.orderId) ? xs.map((x) => (x.orderId === data.orderId ? data : x)) : [data, ...xs]) : xs)), ctrl.signal).catch(() => {});
    return () => ctrl.abort();
  }, []);
  const active = (orders ?? []).filter((o) => !['DELIVERED', 'CANCELLED'].includes(o.status));
  const past = (orders ?? []).filter((o) => ['DELIVERED', 'CANCELLED'].includes(o.status));
  const PAY: Record<string, string> = { cod_due: 'Cash on delivery', pending: 'Payment pending', paid: 'Paid', failed: 'Payment failed', not_required: 'Not charged', refunded_demo: 'Refunded (demo)', refund_pending: 'Refund pending' };
  const card = (o: any) => (
    <Link key={o.orderId} to={`/orders/${o.orderId}`} className="card flex items-center justify-between gap-3 p-4 transition hover:shadow-md" data-testid="order-card">
      <div className="min-w-0">
        <div className="font-bold">{o.restaurant.name}</div>
        <div className="truncate text-sm text-stone-500">{o.items.map((i: any) => `${i.quantity}× ${i.name}`).join(', ')}</div>
        <div className="text-xs text-stone-400">{o.orderId} · {o.createdAt ? new Date(o.createdAt).toLocaleString() : ''} · via {o.placedVia}</div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1"><StatusPill status={o.status} /><div className="font-bold">{inr(o.pricing.total)}</div><div className="text-[11px] text-stone-500">{PAY[o.payment?.status] ?? ''}{o.payment?.mode === 'demo' ? ' · demo' : ''}</div></div>
    </Link>
  );
  return (
    <div className="mx-auto max-w-3xl p-4 md:p-8">
      <PageHeader title="Order history" />
      <ErrorBox error={err} />
      {!orders && !err && <div className="grid h-40 place-items-center"><Spinner className="h-6 w-6 text-brand-500" /></div>}
      {orders && !orders.length && <Empty icon={<Receipt className="h-8 w-8" />} title="No orders yet">Your orders will appear here.</Empty>}
      {active.length > 0 && <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-stone-500">Current</h2>}
      <div className="mb-6 space-y-3">{active.map(card)}</div>
      {past.length > 0 && <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-stone-500">Past</h2>}
      <div className="space-y-3">{past.map(card)}</div>
    </div>
  );
}
