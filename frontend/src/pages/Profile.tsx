import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { BadgeCheck, ChevronRight, Egg, Flame, KeyRound, Leaf, Mail, MapPin, Plus, Salad, Smartphone } from 'lucide-react';
import { DeliveryNote, PasswordField, passwordChecks, validEmail } from './Auth';
import type { EmailDelivery } from '../lib/auth';
import { tokenStore } from '../lib/api';
import { ErrorBox, PageHeader, Spinner } from '../components/ui';
import { ALLERGENS, api } from '../lib/api';
import { useToast } from '../lib/toast';
import { addressShort, selectedAddress, useAuth } from '../lib/auth';

const DIET_OPTIONS = [
  { value: 'veg', label: 'Vegetarian', icon: Leaf, hint: 'No meat, fish or egg' },
  { value: 'nonveg', label: 'Non-vegetarian', icon: Flame, hint: 'Everything' },
  { value: 'jain', label: 'Jain', icon: Salad, hint: 'Veg, no onion/garlic/root veg' },
  { value: 'eggetarian', label: 'Eggetarian', icon: Egg, hint: 'Veg + egg' },
];
const ALLERGEN_LABEL: Record<string, string> = { peanuts: 'Peanuts', tree_nuts: 'Tree nuts', dairy: 'Dairy', gluten: 'Gluten', egg: 'Egg', soy: 'Soy', shellfish: 'Shellfish', fish: 'Fish', sesame: 'Sesame', mustard: 'Mustard' };

/** Profile & food preferences. Saved to the authenticated user; enforced server-side by search, cart and orders. */
export default function Profile() {
  const { user, setUser } = useAuth();
  const { toast, toastError } = useToast();
  const [f, setF] = useState({ name: '', diet: 'nonveg', allergens: [] as string[], defaultBudget: 500 });
  const [custom, setCustom] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (user) setF({ name: user.name, diet: user.diet, allergens: user.allergens, defaultBudget: user.defaultBudget });
  }, [user]);
  const sel = selectedAddress(user);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      setUser((await api('/api/profile', { method: 'PATCH', body: { name: f.name, diet: f.diet, allergens: f.allergens, defaultBudget: Number(f.defaultBudget) } })).user);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };
  const toggle = (a: string) => setF((s) => ({ ...s, allergens: s.allergens.includes(a) ? s.allergens.filter((x) => x !== a) : [...s.allergens, a] }));
  const extra = f.allergens.filter((a) => !ALLERGENS.includes(a));

  return (
    <div className="mx-auto max-w-3xl p-4 md:p-8">
      <PageHeader title="Profile & preferences" subtitle="Your diet, budget, allergies and saved addresses." />
      <ErrorBox error={err} />

      <Link to="/addresses" className="card mb-4 flex items-center gap-3 p-4 transition hover:shadow-md">
        <div className="grid h-10 w-10 place-items-center rounded-xl bg-brand-50 text-brand-600"><MapPin className="h-5 w-5" /></div>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold">Delivery address</div>
          <div className="truncate text-sm text-stone-500">{sel ? `${sel.label} · ${addressShort(sel)}` : 'Not set — add one to start ordering'}</div>
        </div>
        <span className="text-xs font-semibold text-brand-600">{user?.addresses.length ? `${user.addresses.length} saved` : 'Add'}</span>
        <ChevronRight className="h-4 w-4 text-stone-400" />
      </Link>

      <div className="card space-y-6 p-5">
        <div className="max-w-sm">
          <label className="label" htmlFor="p-name">Full name</label><input id="p-name" className="input" maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>

        <section>
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-stone-500">Diet</h2>
          <div role="radiogroup" className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {DIET_OPTIONS.map(({ value, label, icon: Icon, hint }) => (
              <button type="button" role="radio" aria-checked={f.diet === value} key={value} onClick={() => setF({ ...f, diet: value })} className={`rounded-xl border p-3 text-left transition ${f.diet === value ? 'border-brand-400 bg-brand-50 ring-2 ring-brand-100' : 'border-stone-200 hover:bg-stone-50'}`}>
                <Icon className={`h-5 w-5 ${f.diet === value ? 'text-brand-600' : 'text-stone-400'}`} />
                <div className="mt-1 text-sm font-bold">{label}</div>
                <div className="text-[11px] text-stone-500">{hint}</div>
              </button>
            ))}
          </div>
        </section>

        <section>
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wide text-stone-500">Default budget</h2>
          <div className="flex items-center gap-3">
            <div className="relative w-40"><span className="absolute left-3 top-2 text-sm text-stone-400">₹</span><input aria-label="Default budget" className="input pl-7" type="number" min={0} max={100000} value={f.defaultBudget} onChange={(e) => setF({ ...f, defaultBudget: Number(e.target.value) })} /></div>
            <span className="text-xs text-stone-500">per order, including taxes & delivery fees</span>
          </div>
        </section>

        <section>
          <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-stone-500">Allergies</h2>
          <p className="mb-2 text-xs text-stone-500">Optional. Select only what applies — dishes that contain or may contain these are never ordered for you.</p>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-5">
            {ALLERGENS.map((a) => (
              <label key={a} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2 py-1.5 text-sm ${f.allergens.includes(a) ? 'border-red-300 bg-red-50 text-red-700' : 'border-stone-200 text-stone-600'}`}>
                <input type="checkbox" className="accent-red-600" checked={f.allergens.includes(a)} onChange={() => toggle(a)} />
                {ALLERGEN_LABEL[a]}
              </label>
            ))}
            {extra.map((a) => (
              <label key={a} className="flex cursor-pointer items-center gap-2 rounded-lg border border-red-300 bg-red-50 px-2 py-1.5 text-sm text-red-700">
                <input type="checkbox" className="accent-red-600" checked onChange={() => toggle(a)} /> {a}
              </label>
            ))}
          </div>
          <div className="mt-2 flex max-w-sm gap-2">
            <input className="input" placeholder="Other allergy (e.g. kiwi)" value={custom} onChange={(e) => setCustom(e.target.value)} />
            <button type="button" className="btn-ghost" aria-label="Add allergy" onClick={() => { const v = custom.trim().toLowerCase(); if (v) { setF((s) => ({ ...s, allergens: [...new Set([...s.allergens, v])] })); setCustom(''); } }}><Plus className="h-4 w-4" /></button>
          </div>
        </section>

        <button className="btn-primary" onClick={save} disabled={busy}>{busy ? <Spinner /> : saved ? 'Saved ✓' : 'Save preferences'}</button>
        <div className="mt-6 rounded-xl border border-stone-200 p-4 text-sm" data-testid="memory">
          <div className="font-bold">Order memory</div>
          <p className="text-stone-500">Genie suggests "your usual" from your past orders. Clearing it forgets those suggestions (your orders, diet and allergies stay as they are).</p>
          <button className="btn-ghost mt-2 text-sm" onClick={async () => { if (!window.confirm('Forget your usual orders?')) return; try { await api('/api/genie/usual', { method: 'DELETE' }); toast('success', 'Order memory cleared'); } catch (e) { toastError(e); } }}>Clear order memory</button>
        </div>
      </div>
      <LoginSecurity />
    </div>
  );
}

/** How this account signs in: mobile (OTP) and/or email + password. */
function LoginSecurity() {
  const { user, setUser } = useAuth();
  const { toast } = useToast();
  const [sent, setSent] = useState<EmailDelivery | null>(null);
  const [mode, setMode] = useState<null | 'password' | 'add'>(null);
  const [f, setF] = useState({ current: '', next: '', confirm: '', email: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  if (!user || (user as any).isEvalUser) return null;
  const reset = () => { setMode(null); setErr(null); setF({ current: '', next: '', confirm: '', email: '' }); };
  const resend = async () => {
    setErr(null);
    try {
      const r = await api('/api/auth/email/resend-mine', { method: 'POST' });
      if (r.alreadyVerified) return toast('success', 'Email already verified');
      setSent(r);
    } catch (e) { setErr(e); }
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    const email = mode === 'add' ? f.email.trim() : user.email ?? '';
    if (mode === 'add' && !validEmail(email)) return setErr(new Error('Enter a valid email address.'));
    const failed = passwordChecks(f.next, email).find((c) => !c.ok);
    if (failed) return setErr(new Error(`Password: ${failed.label.toLowerCase()}.`));
    if (f.next !== f.confirm) return setErr(new Error('Passwords do not match.'));
    setBusy(true);
    try {
      if (mode === 'password') {
        const r = await api('/api/auth/password/change', { body: { currentPassword: f.current, newPassword: f.next } });
        tokenStore.set(r.token);
        setUser(r.user);
        toast('success', 'Password changed. Other devices were signed out.');
      } else {
        const r = await api('/api/auth/email/add', { body: { email, password: f.next } });
        setUser(r.user);
        setSent(r.verification);
        toast('success', 'Email login added');
      }
      reset();
    } catch (e2) { setErr(e2); } finally { setBusy(false); }
  };
  const row = (Icon: typeof Mail, label: string, value: string | null, badge?: React.ReactNode) => (
    <div className="flex items-center gap-3 py-2">
      <Icon className="h-4 w-4 text-stone-400" />
      <div className="min-w-0 flex-1"><div className="text-xs text-stone-500">{label}</div><div className="truncate text-sm font-semibold">{value ?? <span className="font-normal text-stone-400">Not added</span>}</div></div>
      {badge}
    </div>
  );
  return (
    <div className="card mt-4 p-5" data-testid="login-security">
      <h2 className="mb-1 text-sm font-bold uppercase tracking-wide text-stone-500">Login & security</h2>
      <div className="divide-y divide-stone-100">
        {row(Smartphone, 'Mobile number (OTP login)', user.phone ?? null, user.phone ? <span className="chip bg-green-50 text-green-700"><BadgeCheck className="h-3.5 w-3.5" /> Verified</span> : null)}
        {row(Mail, 'Email (password login)', user.email, user.email ? (user.emailVerified ? <span className="chip bg-green-50 text-green-700"><BadgeCheck className="h-3.5 w-3.5" /> Verified</span> : <button className="text-xs font-semibold text-brand-700" onClick={resend}>Not verified · Resend link</button>) : null)}
      </div>
      <div className="mt-2 space-y-2">
        <DeliveryNote sent={sent} email={user.email ?? ''} kind="verify" />
        {!mode && <ErrorBox error={err} />}
        {!mode && (
          <div className="flex flex-wrap gap-2">
            {user.hasPassword ? <button className="btn-ghost text-sm" onClick={() => setMode('password')}><KeyRound className="h-4 w-4" /> Change password</button> : <button className="btn-ghost text-sm" onClick={() => setMode('add')}><Mail className="h-4 w-4" /> Add email login</button>}
          </div>
        )}
        {mode && (
          <form onSubmit={submit} className="max-w-sm space-y-3 pt-2" noValidate data-testid={mode === 'password' ? 'change-password-form' : 'add-email-form'}>
            {mode === 'add' && <div><label className="label" htmlFor="sec-email">Email</label><input id="sec-email" className="input" type="email" autoComplete="email" maxLength={200} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>}
            {mode === 'password' && <PasswordField id="sec-cur" label="Current password" value={f.current} onChange={(v) => setF({ ...f, current: v })} autoComplete="current-password" />}
            <PasswordField id="sec-new" label={mode === 'password' ? 'New password' : 'Password'} value={f.next} onChange={(v) => setF({ ...f, next: v })} autoComplete="new-password" email={mode === 'add' ? f.email : user.email ?? ''} showRules />
            <PasswordField id="sec-confirm" label="Confirm password" value={f.confirm} onChange={(v) => setF({ ...f, confirm: v })} autoComplete="new-password" />
            <ErrorBox error={err} />
            <div className="flex gap-2">
              <button className="btn-primary text-sm" disabled={busy}>{busy ? <Spinner /> : mode === 'password' ? 'Update password' : 'Add email login'}</button>
              <button type="button" className="btn-ghost text-sm" onClick={reset}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
