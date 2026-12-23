import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { DishRow, ErrorBox, PageHeader, Spinner } from '../components/ui';
import { SPICE, api, qs } from '../lib/api';
import { useAddToCart } from './Restaurant';

export default function MenuPage() {
  const { id } = useParams();
  const [f, setF] = useState({ query: '', cuisine: '', maxPrice: '', maxSpice: '', includeUnavailable: false });
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const { addDish, setQty, qtyOf, err: addErr } = useAddToCart();
  const PAGE = 40;
  const load = async (off = 0) => {
    setBusy(true);
    setErr(null);
    try {
      setData(await api(`/api/restaurants/${id}/menu?${qs({ ...f, includeUnavailable: f.includeUnavailable || undefined, offset: off, limit: PAGE })}`));
      setOffset(off);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const r = data?.restaurant;
  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8">
      <Link to={`/restaurants/${id}`} className="mb-3 inline-flex items-center gap-1 text-sm text-stone-500 hover:text-brand-600"><ArrowLeft className="h-4 w-4" /> Back</Link>
      <PageHeader title={r ? `${r.name} — menu` : 'Menu'} subtitle={r ? `${r.locality}, ${r.city} · ~${r.etaMinutes} min` : undefined} />
      <form onSubmit={(e) => { e.preventDefault(); void load(0); }} className="card mb-4 grid grid-cols-2 gap-2 p-3 md:grid-cols-5">
        <input className="input col-span-2" placeholder="Search this menu" value={f.query} onChange={(e) => setF({ ...f, query: e.target.value })} />
        <input className="input" type="number" placeholder="Max ₹" value={f.maxPrice} onChange={(e) => setF({ ...f, maxPrice: e.target.value })} />
        <select className="input" value={f.maxSpice} onChange={(e) => setF({ ...f, maxSpice: e.target.value })}><option value="">Any spice</option>{SPICE.map((s, i) => <option key={s} value={i}>Up to {s.toLowerCase()}</option>)}</select>
        <button className="btn-primary" disabled={busy}>{busy ? <Spinner /> : 'Apply'}</button>
        <label className="col-span-2 flex items-center gap-2 text-xs text-stone-600 md:col-span-5"><input type="checkbox" checked={f.includeUnavailable} onChange={(e) => setF({ ...f, includeUnavailable: e.target.checked })} /> Show dishes that don't fit my profile (they can't be ordered)</label>
      </form>
      <ErrorBox error={err || addErr} />
      {data && (
        <>
          <div className="mb-2 text-xs text-stone-500">{data.totalDishes} dishes{data.hiddenForSafety ? ` · ${data.hiddenForSafety} hidden for your diet/allergies` : ''}</div>
          <div className="card divide-y divide-stone-100 px-4">
            {data.dishes.map((d: any) => <DishRow key={d.dishId} dish={d} qty={qtyOf(d.dishId)} onQty={setQty} onAdd={r?.isOpen && r?.deliverable !== false ? addDish : undefined} />)}
            {!data.dishes.length && <div className="py-8 text-center text-sm text-stone-500">No dishes match.</div>}
          </div>
          <div className="mt-4 flex justify-between">
            <button className="btn-ghost" disabled={offset === 0 || busy} onClick={() => load(Math.max(0, offset - PAGE))}>Previous</button>
            <span className="self-center text-xs text-stone-500">{offset + 1}–{Math.min(offset + PAGE, data.totalDishes)} of {data.totalDishes}</span>
            <button className="btn-ghost" disabled={offset + PAGE >= data.totalDishes || busy} onClick={() => load(offset + PAGE)}>Next</button>
          </div>
        </>
      )}
    </div>
  );
}
