import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Circle, Eye, EyeOff, Mail, MailCheck, Smartphone } from 'lucide-react';
import { ErrorBox, Logo, Spinner } from '../components/ui';
import { api, ApiError } from '../lib/api';
import { useAuth, type EmailDelivery, type User } from '../lib/auth';

function Shell({ title, subtitle, children, footer }: { title: string; subtitle?: string; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <div className="grid min-h-full place-items-center bg-gradient-to-br from-brand-50 via-white to-red-50 px-4 py-10">
      <div className="w-full max-w-md">
        <Link to="/" className="mb-6 flex justify-center"><Logo /></Link>
        <div className="card p-6 shadow-lg">
          <h1 className="text-xl font-extrabold">{title}</h1>
          {subtitle && <p className="mb-5 mt-1 text-sm text-stone-500">{subtitle}</p>}
          {!subtitle && <div className="mb-5" />}
          {children}
        </div>
        <div className="mt-4 text-center text-sm text-stone-500">{footer}</div>
      </div>
    </div>
  );
}

/** 10-digit Indian mobile number (the server normalises and validates again). */
export const validIndianMobile = (v: string) => /^[6-9]\d{9}$/.test(v.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '').replace(/^0(?=\d{10}$)/, ''));

function useAfterLogin() {
  const nav = useNavigate();
  const loc = useLocation() as any;
  return (u: User) => {
    const next = sessionStorage.getItem('twiggy.next');
    if (!u.addresses.length) return nav('/addresses?setup=1', { replace: true });
    sessionStorage.removeItem('twiggy.next');
    nav(next && next.startsWith('/group/') ? next : loc.state?.from ?? '/genie', { replace: true });
  };
}

/**
 * Phone number → one-time code. Without an SMS provider the server runs in development OTP mode and
 * returns the code; we show it clearly labelled "Development mode — no SMS was sent".
 */
function PhoneOtp({ mode }: { mode: 'login' | 'signup' }) {
  const { verifyOtp } = useAuth();
  const after = useAfterLogin();
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState<{ phone: string; delivery: 'sms' | 'dev'; devCode?: string; notice?: string } | null>(null);
  const [cooldown, setCooldown] = useState(0);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!cooldown) return;
    const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    setErr(null);
    if (!validIndianMobile(phone)) return setErr(new Error('Enter a valid 10-digit Indian mobile number.'));
    setBusy(true);
    try {
      const r = await api('/api/auth/otp/request', { body: { phone } });
      setSent(r);
      setStep('code');
      setCode('');
      setCooldown(30);
      setTimeout(() => codeRef.current?.focus(), 50);
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!/^\d{6}$/.test(code)) return setErr(new Error('Enter the 6-digit code.'));
    setBusy(true);
    try {
      const { user } = await verifyOtp(phone, code, mode === 'signup' ? name.trim() || undefined : undefined);
      after(user);
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };

  if (step === 'phone')
    return (
      <form onSubmit={send} className="space-y-4" data-testid="phone-form">
        <div>
          <label className="label" htmlFor="p-phone">Mobile number</label>
          <div className="flex">
            <span className="grid place-items-center rounded-l-xl border border-r-0 border-stone-200 bg-stone-50 px-3 text-sm font-semibold text-stone-600">+91</span>
            <input id="p-phone" className="input rounded-l-none" type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={14} placeholder="98765 43210" required value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d\s]/g, ''))} autoFocus />
          </div>
        </div>
        {mode === 'signup' && (
          <div><label className="label" htmlFor="p-name">Name (optional)</label><input id="p-name" className="input" autoComplete="name" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} /></div>
        )}
        <ErrorBox error={err} />
        <button className="btn-primary w-full py-2.5" disabled={busy}>{busy ? <Spinner /> : 'Get OTP'}</button>
        <p className="text-center text-xs text-stone-400">{mode === 'signup' ? 'Diet, allergies, budget and addresses can be set after you sign in.' : "We'll send a one-time code to this number."}</p>
      </form>
    );

  return (
    <form onSubmit={verify} className="space-y-4" data-testid="otp-form">
      <div className="text-sm text-stone-600">
        Enter the 6-digit code {sent?.delivery === 'sms' ? 'sent by SMS to' : 'for'} <b>{sent?.phone}</b>{' '}
        <button type="button" className="font-semibold text-brand-700" onClick={() => { setStep('phone'); setErr(null); }}>Change</button>
      </div>
      {sent?.delivery === 'dev' && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="dev-otp">
          <b>Development mode — no SMS was sent.</b> Your code is <span className="font-mono text-base font-bold tracking-widest">{sent.devCode}</span>{' '}
          <button type="button" className="ml-1 font-semibold underline" onClick={() => setCode(sent.devCode ?? '')}>Fill it</button>
        </div>
      )}
      <div>
        <label className="label" htmlFor="p-code">One-time code</label>
        <input id="p-code" ref={codeRef} className="input text-center font-mono text-xl tracking-[0.5em]" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      </div>
      <ErrorBox error={err} />
      <button className="btn-primary w-full py-2.5" disabled={busy || code.length !== 6}>{busy ? <Spinner /> : mode === 'signup' ? 'Verify & create account' : 'Verify & log in'}</button>
      <div className="text-center text-xs text-stone-500">{cooldown ? `Resend code in ${cooldown}s` : <button type="button" className="font-semibold text-brand-700" onClick={() => void send()}>Resend code</button>}</div>
    </form>
  );
}

/** Same rule as the server (authService.passwordProblem). */
const COMMON = ['password', 'password1', 'password123', '12345678', '123456789', '1234567890', 'qwerty123', 'iloveyou1', 'abc12345', 'admin123', 'welcome1', 'india123', 'twiggy123'];
export function passwordChecks(pw: string, email = '') {
  return [
    { ok: pw.length >= 8 && pw.length <= 128, label: '8 or more characters' },
    { ok: /[A-Za-z]/.test(pw) && /\d/.test(pw), label: 'At least one letter and one number' },
    { ok: !!pw && !COMMON.includes(pw.toLowerCase()) && pw.toLowerCase() !== email.trim().toLowerCase(), label: 'Not a common password or your email' },
  ];
}
export const validEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());

export function PasswordField({ id, label, value, onChange, autoComplete, email, showRules }: { id: string; label: string; value: string; onChange: (v: string) => void; autoComplete: string; email?: string; showRules?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      <div className="relative">
        <input id={id} className="input pr-10" type={show ? 'text' : 'password'} required maxLength={128} value={value} onChange={(e) => onChange(e.target.value)} autoComplete={autoComplete} />
        <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-stone-400 hover:text-stone-600" aria-label={show ? 'Hide password' : 'Show password'} onClick={() => setShow(!show)}>
          {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      </div>
      {showRules && (
        <ul className="mt-1.5 space-y-0.5 text-xs" data-testid="pw-rules">
          {passwordChecks(value, email).map((c) => (
            <li key={c.label} className={`flex items-center gap-1.5 ${c.ok ? 'text-green-700' : 'text-stone-500'}`}>
              {c.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <Circle className="h-3.5 w-3.5" />} {c.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Shows where the link went. In development mode (no SMTP) the link is shown, clearly labelled. */
export function DeliveryNote({ sent, email, kind }: { sent: EmailDelivery | null; email: string; kind: 'verify' | 'reset' }) {
  if (!sent || sent.delivery === 'none') return null;
  if (sent.delivery === 'email')
    return <div className="rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-900">We sent a {kind === 'verify' ? 'verification' : 'password reset'} link to <b>{email}</b>. Check your inbox and spam folder.</div>;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="dev-email-link">
      <b>Development mode — no email was sent.</b>{' '}
      {sent.devLink ? (
        <>Open your {kind === 'verify' ? 'verification' : 'reset'} link: <a className="break-all font-semibold underline" href={sent.devLink}>{kind === 'verify' ? 'Verify email' : 'Reset password'}</a></>
      ) : (
        'If an account exists for this email, its link would appear here.'
      )}
    </div>
  );
}

function EmailLogin() {
  const { login } = useAuth();
  const after = useAfterLogin();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [unverified, setUnverified] = useState(false);
  const [resent, setResent] = useState<EmailDelivery | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    setUnverified(false);
    if (!validEmail(email)) return setErr(new Error('Enter a valid email address.'));
    if (!password) return setErr(new Error('Enter your password.'));
    setBusy(true);
    try {
      after(await login(email.trim(), password));
    } catch (e2) {
      if (e2 instanceof ApiError && e2.code === 'EMAIL_NOT_VERIFIED') setUnverified(true);
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  const resend = async () => {
    setErr(null);
    try {
      setResent(await api('/api/auth/email/resend-verification', { body: { email: email.trim() } }));
    } catch (e2) {
      setErr(e2);
    }
  };
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="email-form" noValidate>
      <div><label className="label" htmlFor="l-email">Email</label><input id="l-email" className="input" type="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" autoFocus /></div>
      <PasswordField id="l-pw" label="Password" value={password} onChange={setPassword} autoComplete="current-password" />
      <div className="-mt-2 text-right"><Link to={`/forgot-password${validEmail(email) ? `?email=${encodeURIComponent(email.trim())}` : ''}`} className="text-xs font-semibold text-brand-700">Forgot password?</Link></div>
      <ErrorBox error={err} />
      {unverified && !resent && <button type="button" className="btn-ghost w-full text-sm" onClick={resend}><Mail className="h-4 w-4" /> Resend verification link</button>}
      <DeliveryNote sent={resent} email={email} kind="verify" />
      <button className="btn-primary w-full py-2.5" disabled={busy}>{busy ? <Spinner /> : 'Log in'}</button>
    </form>
  );
}

function EmailSignup() {
  const { register } = useAuth();
  const after = useAfterLogin();
  const [f, setF] = useState({ name: '', email: '', password: '', confirm: '' });
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Awaited<ReturnType<typeof register>> | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!f.name.trim()) return setErr(new Error('Enter your name.'));
    if (!validEmail(f.email)) return setErr(new Error('Enter a valid email address.'));
    const failed = passwordChecks(f.password, f.email).find((c) => !c.ok);
    if (failed) return setErr(new Error(`Password: ${failed.label.toLowerCase()}.`));
    if (f.password !== f.confirm) return setErr(new Error('Passwords do not match.'));
    setBusy(true);
    try {
      const r = await register({ name: f.name.trim(), email: f.email.trim(), password: f.password });
      if (r.signedIn && r.verification.delivery === 'none') return after(r.user);
      setDone(r);
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  if (done)
    return (
      <div className="space-y-4" data-testid="signup-done">
        <div className="flex items-center gap-2 text-green-700"><MailCheck className="h-5 w-5" /><b>Account created</b></div>
        {done.verificationRequired ? <p className="text-sm text-stone-600">Verify your email, then log in.</p> : <p className="text-sm text-stone-600">You're signed in. Verifying your email lets you reset your password later.</p>}
        <DeliveryNote sent={done.verification} email={done.user.email ?? ''} kind="verify" />
        {done.signedIn ? <button className="btn-primary w-full py-2.5" onClick={() => after(done.user)}>Continue</button> : <Link className="btn-primary w-full py-2.5" to="/login?method=email">Go to log in</Link>}
      </div>
    );
  return (
    <form onSubmit={submit} className="space-y-4" data-testid="email-signup-form" noValidate>
      <div><label className="label" htmlFor="s-name">Full name</label><input id="s-name" className="input" autoComplete="name" required maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></div>
      <div><label className="label" htmlFor="s-email">Email</label><input id="s-email" className="input" type="email" autoComplete="email" required maxLength={200} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
      <PasswordField id="s-pw" label="Password" value={f.password} onChange={(v) => setF({ ...f, password: v })} autoComplete="new-password" email={f.email} showRules />
      <PasswordField id="s-pw2" label="Confirm password" value={f.confirm} onChange={(v) => setF({ ...f, confirm: v })} autoComplete="new-password" />
      <ErrorBox error={err} />
      <button className="btn-primary w-full py-2.5" disabled={busy}>{busy ? <Spinner /> : 'Create account'}</button>
      <p className="text-center text-xs text-stone-400">Diet, allergies, budget and addresses can be set after you sign in.</p>
    </form>
  );
}

function MethodTabs({ method, onChange }: { method: 'phone' | 'email'; onChange: (m: 'phone' | 'email') => void }) {
  const tab = (m: 'phone' | 'email', label: string, Icon: typeof Mail) => (
    <button type="button" role="tab" aria-selected={method === m} onClick={() => onChange(m)} className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg py-2 text-sm font-semibold transition ${method === m ? 'bg-white text-stone-900 shadow-sm' : 'text-stone-500 hover:text-stone-700'}`}>
      <Icon className="h-4 w-4" /> {label}
    </button>
  );
  return (
    <div role="tablist" className="mb-5 flex gap-1 rounded-xl bg-stone-100 p-1">
      {tab('phone', 'Mobile number', Smartphone)}
      {tab('email', 'Email', Mail)}
    </div>
  );
}
function useMethod() {
  const [params, setParams] = useSearchParams();
  const method = params.get('method') === 'email' ? 'email' : 'phone';
  return [method, (m: 'phone' | 'email') => setParams(m === 'email' ? { method: 'email' } : {}, { replace: true })] as const;
}

export function Login() {
  const [method, setMethod] = useMethod();
  return (
    <Shell title="Log in" subtitle={method === 'email' ? 'Use your email and password' : 'Use your mobile number'} footer={<>New to Twiggy? <Link className="font-semibold text-brand-600" to={`/register${method === 'email' ? '?method=email' : ''}`}>Create an account</Link></>}>
      <MethodTabs method={method} onChange={setMethod} />
      {method === 'email' ? <EmailLogin /> : <PhoneOtp mode="login" />}
    </Shell>
  );
}

export function Register() {
  const [method, setMethod] = useMethod();
  return (
    <Shell title="Create your account" subtitle={method === 'email' ? 'Your name, email and a password' : "Just your mobile number — that's it"} footer={<>Already have an account? <Link className="font-semibold text-brand-600" to={`/login${method === 'email' ? '?method=email' : ''}`}>Log in</Link></>}>
      <MethodTabs method={method} onChange={setMethod} />
      {method === 'email' ? <EmailSignup /> : <PhoneOtp mode="signup" />}
    </Shell>
  );
}

export function ForgotPassword() {
  const [params] = useSearchParams();
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [sent, setSent] = useState<(EmailDelivery & { message?: string }) | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!validEmail(email)) return setErr(new Error('Enter a valid email address.'));
    setBusy(true);
    try {
      setSent(await api('/api/auth/password/forgot', { body: { email: email.trim() } }));
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell title="Reset your password" subtitle="We'll email you a link to set a new password" footer={<Link className="font-semibold text-brand-600" to="/login?method=email">Back to log in</Link>}>
      {sent ? (
        <div className="space-y-3" data-testid="forgot-sent">
          <p className="text-sm text-stone-600">{sent.message}</p>
          <DeliveryNote sent={sent} email={email} kind="reset" />
          <p className="text-xs text-stone-400">Signed up with a mobile number? Log in with your number instead — no password needed.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate data-testid="forgot-form">
          <div><label className="label" htmlFor="f-email">Email</label><input id="f-email" className="input" type="email" autoComplete="email" required maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} autoFocus /></div>
          <ErrorBox error={err} />
          <button className="btn-primary w-full py-2.5" disabled={busy}>{busy ? <Spinner /> : 'Send reset link'}</button>
        </form>
      )}
    </Shell>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const { user, logout } = useAuth();
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr(null);
    const failed = passwordChecks(pw).find((c) => !c.ok);
    if (failed) return setErr(new Error(`Password: ${failed.label.toLowerCase()}.`));
    if (pw !== pw2) return setErr(new Error('Passwords do not match.'));
    setBusy(true);
    try {
      await api('/api/auth/password/reset', { body: { token, password: pw }, token: null });
      if (user) await logout(); // the reset signed out every session
      setDone(true);
    } catch (e2) {
      setErr(e2);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Shell title="Set a new password" footer={<Link className="font-semibold text-brand-600" to="/login?method=email">Back to log in</Link>}>
      {!token ? (
        <div className="space-y-3"><ErrorBox error={new Error('This reset link is incomplete. Request a new one.')} /><Link className="btn-ghost w-full" to="/forgot-password">Request a new link</Link></div>
      ) : done ? (
        <div className="space-y-4" data-testid="reset-done">
          <div className="flex items-center gap-2 text-green-700"><CheckCircle2 className="h-5 w-5" /><b>Password updated</b></div>
          <p className="text-sm text-stone-600">You've been signed out everywhere. Log in with your new password.</p>
          <Link className="btn-primary w-full py-2.5" to="/login?method=email">Log in</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate data-testid="reset-form">
          <PasswordField id="r-pw" label="New password" value={pw} onChange={setPw} autoComplete="new-password" showRules />
          <PasswordField id="r-pw2" label="Confirm new password" value={pw2} onChange={setPw2} autoComplete="new-password" />
          <ErrorBox error={err} />
          {err instanceof ApiError && err.code === 'LINK_INVALID' && <Link className="btn-ghost w-full" to="/forgot-password">Request a new link</Link>}
          <button className="btn-primary w-full py-2.5" disabled={busy}>{busy ? <Spinner /> : 'Update password'}</button>
        </form>
      )}
    </Shell>
  );
}

export function VerifyEmail() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const { user, refresh } = useAuth();
  const [state, setState] = useState<{ status: 'working' | 'ok' | 'error'; email?: string; error?: unknown }>({ status: 'working' });
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return; // links are single-use: never verify twice (React strict mode runs effects twice)
    ran.current = true;
    if (!token) return setState({ status: 'error', error: new Error('This verification link is incomplete.') });
    api('/api/auth/email/verify', { body: { token }, token: null })
      .then((r) => {
        setState({ status: 'ok', email: r.email });
        void refresh();
      })
      .catch((e) => setState({ status: 'error', error: e }));
  }, [token, refresh]);
  return (
    <Shell title="Verify your email" footer={<Link className="font-semibold text-brand-600" to={user ? '/profile' : '/login?method=email'}>{user ? 'Go to profile' : 'Go to log in'}</Link>}>
      {state.status === 'working' && <div className="flex items-center gap-2 text-sm text-stone-500"><Spinner /> Verifying…</div>}
      {state.status === 'ok' && (
        <div className="space-y-4" data-testid="verify-ok">
          <div className="flex items-center gap-2 text-green-700"><MailCheck className="h-5 w-5" /><b>{state.email} is verified</b></div>
          <Link className="btn-primary w-full py-2.5" to={user ? '/genie' : '/login?method=email'}>{user ? 'Continue' : 'Log in'}</Link>
        </div>
      )}
      {state.status === 'error' && (
        <div className="space-y-3" data-testid="verify-error">
          <ErrorBox error={state.error} />
          <p className="text-sm text-stone-500">{user ? 'Request a new link from your profile.' : 'Log in with email to request a new link.'}</p>
        </div>
      )}
    </Shell>
  );
}
