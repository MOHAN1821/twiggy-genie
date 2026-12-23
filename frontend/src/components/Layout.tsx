import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Bot, Compass, LogOut, Receipt, ShoppingBag, UserRound } from 'lucide-react';
import { Logo } from './ui';
import AddressPill from './AddressPill';
import NotificationBell from './NotificationBell';
import { useEffect, useState } from 'react';

/** One bell instance only (it owns a live connection and toasts), placed in whichever header is visible. */
function useIsDesktop() {
  const q = '(min-width: 768px)';
  const [d, setD] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setD(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return d;
}
import { useAuth } from '../lib/auth';
import { useCart } from '../lib/cart';

const NAV = [
  { to: '/genie', label: 'Genie', icon: Bot },
  { to: '/discover', label: 'Discover', icon: Compass },
  { to: '/cart', label: 'Cart', icon: ShoppingBag },
  { to: '/orders', label: 'Orders', icon: Receipt },
  { to: '/profile', label: 'Profile', icon: UserRound },
];

export default function Layout() {
  const isDesktop = useIsDesktop();
  const { user, logout } = useAuth();
  const { cart } = useCart();
  const nav = useNavigate();
  const count = cart?.itemCount ?? 0;
  const link = ({ isActive }: { isActive: boolean }) =>
    `flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold transition ${isActive ? 'bg-brand-50 text-brand-700' : 'text-stone-600 hover:bg-stone-50'}`;
  return (
    <div className="flex h-full">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-stone-100 bg-white p-4 md:flex">
        <button onClick={() => nav('/')} className="mb-8 text-left">
          <Logo />
        </button>
        <nav className="space-y-1">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className={link}>
              <Icon className="h-5 w-5" /> {label}
              {to === '/cart' && count > 0 && <span className="ml-auto rounded-full bg-chili-500 px-2 text-xs text-white">{count}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto rounded-2xl bg-gradient-to-br from-brand-50 to-red-50 p-3 text-xs text-stone-600">
          <div className="font-bold text-stone-800">{user?.name || user?.email}</div>
          <div className="mt-0.5 capitalize">{user?.diet} · budget ₹{user?.defaultBudget}</div>
          {user?.allergens?.length ? <div className="mt-0.5">Avoids: {user.allergens.join(', ')}</div> : null}
          <button className="mt-2 flex items-center gap-1 font-semibold text-red-600 hover:underline" onClick={async () => { await logout(); nav('/', { replace: true }); }}>
            <LogOut className="h-3.5 w-3.5" /> Log out
          </button>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="hidden items-center justify-between border-b border-stone-100 bg-white px-6 py-2 md:flex">
          <AddressPill />
          {isDesktop && <NotificationBell />}
        </header>
        <header className="flex items-center justify-between gap-2 border-b border-stone-100 px-3 py-2 md:hidden">
          <AddressPill />
          {!isDesktop && <div className="ml-auto"><NotificationBell /></div>}
          <button className="btn-ghost px-3 py-1.5" onClick={async () => { await logout(); nav('/', { replace: true }); }}>
            <LogOut className="h-4 w-4" />
          </button>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto pb-20 md:pb-0">
          <Outlet />
        </main>
        <nav className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-5 border-t border-stone-200 bg-white/95 backdrop-blur md:hidden">
          {NAV.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className={({ isActive }) => `relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-semibold ${isActive ? 'text-brand-600' : 'text-stone-500'}`}>
              <Icon className="h-5 w-5" />
              {label}
              {to === '/cart' && count > 0 && <span className="absolute right-5 top-1 rounded-full bg-chili-500 px-1.5 text-[10px] text-white">{count}</span>}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  );
}
