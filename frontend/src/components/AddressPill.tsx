import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Briefcase, Check, ChevronDown, Home, MapPin, Plus } from 'lucide-react';
import { api } from '../lib/api';
import { addressLines, addressShort, selectedAddress, useAuth, type Address } from '../lib/auth';
import { useCart } from '../lib/cart';

export const TypeIcon = ({ type, className = 'h-4 w-4' }: { type: string; className?: string }) =>
  type === 'work' ? <Briefcase className={className} /> : type === 'home' ? <Home className={className} /> : <MapPin className={className} />;

/** Swiggy-style delivery-location selector shown in the app header. */
export default function AddressPill() {
  const { user, setUser } = useAuth();
  const { refresh } = useCart();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const sel = selectedAddress(user);

  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const choose = async (a: Address) => {
    setBusy(true);
    try {
      setUser((await api(`/api/profile/addresses/${a.id}/select`, { method: 'POST' })).user);
      await refresh();
      setOpen(false);
    } finally {
      setBusy(false);
    }
  };

  if (!user) return null;
  if (!sel)
    return (
      <button onClick={() => nav('/addresses?setup=1')} className="flex items-center gap-2 rounded-xl bg-brand-50 px-3 py-1.5 text-sm font-semibold text-brand-700 ring-1 ring-brand-200 hover:bg-brand-100">
        <MapPin className="h-4 w-4" /> Set delivery location
      </button>
    );
  return (
    <div className="relative" ref={ref}>
      <button aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(!open)} className="group flex max-w-[16rem] items-center gap-2 rounded-xl px-2 py-1 text-left hover:bg-stone-50 md:max-w-xs">
        <MapPin className="h-5 w-5 shrink-0 text-brand-500" />
        <span className="min-w-0">
          <span className="flex items-center gap-1 text-sm font-extrabold">
            {sel.label}
            <ChevronDown className={`h-4 w-4 text-brand-500 transition ${open ? 'rotate-180' : ''}`} />
          </span>
          <span className="block truncate text-xs text-stone-500">{addressShort(sel)}</span>
        </span>
      </button>
      {open && (
        <div role="listbox" className="absolute left-0 top-full z-40 mt-2 w-80 rounded-2xl border border-stone-200 bg-white p-2 shadow-xl animate-fade-up">
          <div className="px-2 pb-1 pt-1 text-xs font-semibold uppercase tracking-wide text-stone-400">Deliver to</div>
          {user.addresses.map((a) => (
            <button key={a.id} role="option" aria-selected={a.id === sel.id} disabled={busy} onClick={() => choose(a)} className={`flex w-full items-start gap-3 rounded-xl px-2 py-2 text-left hover:bg-stone-50 ${a.id === sel.id ? 'bg-brand-50' : ''}`}>
              <TypeIcon type={a.type} className="mt-0.5 h-4 w-4 shrink-0 text-stone-500" />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold">{a.label}</span>
                {addressLines(a).map((l, i) => <span key={i} className="block truncate text-xs text-stone-500">{l}</span>)}
              </span>
              {a.id === sel.id && <Check className="h-4 w-4 text-brand-600" />}
            </button>
          ))}
          <div className="mt-1 flex gap-2 border-t border-stone-100 pt-2">
            <Link to="/addresses?new=1" onClick={() => setOpen(false)} className="btn-ghost flex-1 py-1.5 text-xs"><Plus className="h-3.5 w-3.5" /> Add address</Link>
            <Link to="/addresses" onClick={() => setOpen(false)} className="btn-ghost flex-1 py-1.5 text-xs">Manage</Link>
          </div>
        </div>
      )}
    </div>
  );
}
