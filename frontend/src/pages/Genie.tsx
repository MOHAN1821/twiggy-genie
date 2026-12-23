import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, Bot, CheckCircle2, ChevronDown, Clock, History, MapPin, MessageSquarePlus, Mic, Send, ShoppingBag, Trash2, Volume2, VolumeX, Wrench, X } from 'lucide-react';
import { Bill, ErrorBox, RichText, Spinner, StatusPill, STATUS_FLOW } from '../components/ui';
import { api, inr, streamSse, distanceLabel, etaLabel } from '../lib/api';
import { selectedAddress, useAuth } from '../lib/auth';
import { useCart } from '../lib/cart';
import GenieResults, { type ResultGroup } from '../components/GenieResults';

interface ToolChip { id: string; name: string; status: 'running' | 'ok' | 'error'; summary?: string; args?: unknown; ms?: number }
interface Msg { id: string; role: 'user' | 'assistant'; content: string; tools: ToolChip[]; streaming?: boolean; error?: string; hasPreview?: boolean; orderId?: string; results?: ResultGroup[] }
let msgSeq = 0;
const mid = () => `m${Date.now().toString(36)}${++msgSeq}`;

const EXAMPLES = [
  'Spicy vegetarian food under ₹300 in 30 minutes, no peanuts.',
  '2 kg apples and a dozen bananas',
  'Milk, bread and 6 eggs',
  'A black forest cake under ₹500',
  'Show me fruits',
  'Chicken biryani and a mango lassi under ₹600',
];

/** Bonus: suggestion based on the time of day (India time). */
export function timeOfDaySuggestion(now = new Date()): { label: string; prompt: string } {
  const h = new Date(now.getTime() + (330 + now.getTimezoneOffset()) * 60_000).getHours();
  if (h >= 6 && h < 11) return { label: 'Breakfast time', prompt: 'Idli or dosa for breakfast under ₹200' };
  if (h >= 11 && h < 16) return { label: 'Lunch time', prompt: 'A thali or meal under ₹300 in 40 minutes' };
  if (h >= 16 && h < 19) return { label: 'Evening snack', prompt: 'A quick snack under ₹200 in 30 minutes' };
  if (h >= 19 && h < 23) return { label: 'Dinner time', prompt: 'Biryani for dinner under ₹400' };
  return { label: 'Late night', prompt: 'Late-night pizza or burger under ₹400' };
}
/** Bonus: suggestion from the current weather (Open-Meteo, no key) at the saved address' coordinates. */
export function weatherSuggestion(w: { temperature: number; code: number } | null): { label: string; prompt: string } | null {
  if (!w) return null;
  const rain = (w.code >= 51 && w.code <= 67) || (w.code >= 80 && w.code <= 82) || w.code >= 95;
  if (rain) return { label: `Rainy, ${Math.round(w.temperature)}°C`, prompt: 'Hot pakoras or soup under ₹250' };
  if (w.temperature >= 33) return { label: `Hot day, ${Math.round(w.temperature)}°C`, prompt: 'Something cold — ice cream or a shake under ₹200' };
  if (w.temperature <= 16) return { label: `Chilly, ${Math.round(w.temperature)}°C`, prompt: 'Hot soup or momos under ₹250' };
  return null;
}
async function fetchWeather(lat: number, lng: number) {
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lng}&current=temperature_2m,weather_code`);
    if (!r.ok) return null;
    const c = (await r.json()).current;
    return typeof c?.temperature_2m === 'number' ? { temperature: c.temperature_2m, code: Number(c.weather_code ?? 0) } : null;
  } catch {
    return null;
  }
}

const STATUS_TEXT: Record<string, string> = { ACCEPTED: 'accepted by the restaurant', PREPARING: 'being prepared', OUT_FOR_DELIVERY: 'out for delivery 🛵', DELIVERED: 'delivered. Enjoy your meal! 🎉', CANCELLED: 'cancelled' };
const speakable = (t: string) => t.replace(/\*\*|__|[*_`#>]/g, '').replace(/₹/g, 'rupees ').replace(/\n+/g, '. ').slice(0, 600);

function ToolTrace({ tools }: { tools: ToolChip[] }) {
  const [open, setOpen] = useState(false);
  if (!tools.length) return null;
  return (
    <div className="mb-2">
      <button onClick={() => setOpen(!open)} className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <Wrench className="h-3.5 w-3.5 text-stone-400" />
        {tools.map((t) => (
          <span key={t.id} className={`chip font-mono ${t.status === 'running' ? 'bg-brand-50 text-brand-700' : t.status === 'ok' ? 'bg-stone-100 text-stone-600' : 'bg-red-50 text-red-700'}`}>
            {t.status === 'running' ? <Spinner className="h-3 w-3" /> : t.status === 'ok' ? '✓' : '✗'} {t.name}
          </span>
        ))}
        <ChevronDown className={`h-3.5 w-3.5 text-stone-400 transition ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="mt-2 space-y-1.5 rounded-xl border border-stone-200 bg-stone-50 p-2 font-mono text-[11px] text-stone-600">
          {tools.map((t) => (
            <div key={t.id}>
              <span className="font-semibold text-stone-800">{t.name}</span>
              {t.args !== undefined && <span className="text-stone-400"> {JSON.stringify(t.args).slice(0, 160)}</span>}
              {t.summary && <div className="pl-3">→ {t.summary}{t.ms !== undefined ? ` (${t.ms} ms)` : ''}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function Genie() {
  const { conversationId: routeId } = useParams();
  const nav = useNavigate();
  const { user, refresh: refreshAuth } = useAuth();
  const [showAllMsgs, setShowAllMsgs] = useState(false);
  const { cart, setCart, refresh: refreshCart } = useCart();
  const [conversationId, setConversationId] = useState<string | undefined>(routeId);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [input, setInput] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [preview, setPreview] = useState<any>(null);
  const [order, setOrder] = useState<any>(null);
  const [awaiting, setAwaiting] = useState<string[]>([]);
  const [ack, setAck] = useState(false);
  const [history, setHistory] = useState<any[]>([]);
  const [showPanel, setShowPanel] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const streamingFor = useRef<string | undefined>(undefined);
  const [listening, setListening] = useState(false);
  const recRef = useRef<any>(null);
  const [heard, setHeard] = useState('');
  const [usual, setUsual] = useState<any>(null);
  const [voiceOut, setVoiceOut] = useState(() => {
    try {
      return localStorage.getItem('twiggy.voiceOut') === '1';
    } catch {
      return false;
    }
  });
  const voiceOutRef = useRef(voiceOut);
  const announced = useRef<Record<string, string>>({});
  const speak = (text: string) => {
    if (!voiceOutRef.current || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const u = new SpeechSynthesisUtterance(speakable(text));
    u.lang = 'en-IN';
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
  };
  const toggleVoice = () => {
    const v = !voiceOut;
    setVoiceOut(v);
    voiceOutRef.current = v;
    try {
      localStorage.setItem('twiggy.voiceOut', v ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (!v && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  };
  const tod = timeOfDaySuggestion();
  const [weather, setWeather] = useState<{ label: string; prompt: string } | null>(null);
  const selForWeather = selectedAddress(user);
  useEffect(() => {
    const a = selForWeather;
    if (!a || typeof a.lat !== 'number' || typeof a.lng !== 'number') return setWeather(null);
    let off = false;
    void fetchWeather(a.lat, a.lng).then((w) => { if (!off) setWeather(weatherSuggestion(w)); });
    return () => { off = true; };
  }, [selForWeather?.id, selForWeather?.lat, selForWeather?.lng]);
  const bottom = useRef<HTMLDivElement>(null);
  const sel = selectedAddress(user);
  const abortRef = useRef<AbortController | null>(null);

  const loadHistory = useCallback(() => api('/api/genie/conversations').then((r) => setHistory(r.conversations)).catch(() => {}), []);
  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    // switching to another chat stops a running reply (but not the navigation to the chat it just created)
    if (abortRef.current && routeId !== streamingFor.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    setConversationId(routeId);
    setShowHistory(false);
    setShowAllMsgs(false);
    if (routeId && routeId === conversationId && msgs.length) return; // the chat we are already showing
    setPreview(null);
    setOrder(null);
    setAwaiting([]);
    setAck(false);
    if (!routeId) {
      setMsgs([]);
      return;
    }
    let off = false;
    api(`/api/genie/conversations/${routeId}`)
      .then((r) => {
        if (off) return;
        setMsgs(r.conversation.messages.map((m: any) => ({ id: mid(), role: m.role, content: m.content, tools: (m.toolCalls ?? []).map((t: any, i: number) => ({ id: `${i}`, name: t.name, status: t.ok ? 'ok' : 'error', summary: t.code })), results: m.meta?.results })));
        const last = [...r.conversation.messages].reverse().find((m: any) => m.role === 'assistant');
        setAwaiting(last?.meta?.awaiting ?? []);
        if (r.pendingPreview) {
          // a preview that is still waiting for confirmation survives a reload
          setPreview(r.pendingPreview);
          setMsgs((all) => {
            const idx = all.map((m) => m.role).lastIndexOf('assistant');
            return all.map((m, i) => (i === idx ? { ...m, hasPreview: true } : m));
          });
        }
      })
      .catch((e) => !off && setError(e));
    return () => {
      off = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeId]);

  useEffect(() => {
    api('/api/genie/usual').then((r) => setUsual(r.usual)).catch(() => setUsual(null));
  }, []);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth' });
  }, [msgs]);

  // Live order status pushed by the server (SSE) — reconnects with back-off if the stream drops
  useEffect(() => {
    const ctrl = new AbortController();
    // seed with the user's active orders so their next status change is announced (survives reloads)
    api('/api/orders?limit=5')
      .then((r) => {
        for (const o of r.orders ?? []) if (!['DELIVERED', 'CANCELLED'].includes(o.status)) announced.current[o.orderId] ??= o.status;
      })
      .catch(() => {});
    const onEvent = (type: string, data: any) => {
      if (type !== 'order') return;
      setOrder((o: any) => (!o || o.orderId === data.orderId ? data : o));
      // G3: push status changes of orders placed from this chat into the conversation
      const prev = announced.current[data.orderId];
      if (prev && prev !== data.status && STATUS_TEXT[data.status]) {
        const text = `📦 Order **${data.orderId}** is ${STATUS_TEXT[data.status]}${data.status !== 'DELIVERED' && data.status !== 'CANCELLED' && data.etaMinutes ? ` (ETA ~${data.etaMinutes} min)` : ''}`;
        setMsgs((m) => [...m, { id: mid(), role: 'assistant', content: text, tools: [] }]);
        speak(text);
      }
      if (prev) announced.current[data.orderId] = data.status;
    };
    void (async () => {
      let delay = 1000;
      while (!ctrl.signal.aborted) {
        const started = Date.now();
        try {
          await streamSse('/api/orders/stream', undefined, onEvent, ctrl.signal);
        } catch {
          /* dropped or server restarting — retry below */
        }
        if (ctrl.signal.aborted) break;
        if (Date.now() - started > 30_000) delay = 1000; // it was healthy for a while: reset back-off
        await new Promise((r) => setTimeout(r, delay));
        delay = Math.min(delay * 2, 30_000);
      }
    })();
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setInput('');
    setError(null);
    setBusy(true);
    const aid = mid();
    setMsgs((m) => [...m, { id: mid(), role: 'user', content: message, tools: [] }, { id: aid, role: 'assistant', content: '', tools: [], streaming: true }]);
    // update THIS reply by id (order updates may be appended while it streams)
    const patch = (fn: (m: Msg) => Msg) => setMsgs((all) => all.map((m) => (m.id === aid ? fn(m) : m)));
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    streamingFor.current = conversationId;
    let gotDone = false;
    try {
      await streamSse('/api/genie/chat', { message, conversationId }, (type, e) => {
        if (type === 'meta') {
          streamingFor.current = e.conversationId;
          if (!conversationId) {
            setConversationId(e.conversationId);
            nav(`/genie/${e.conversationId}`, { replace: true });
          }
        } else if (type === 'tool_call') patch((m) => ({ ...m, tools: [...m.tools, { id: e.id, name: e.name, status: 'running', args: e.args }] }));
        else if (type === 'tool_result') patch((m) => ({ ...m, tools: m.tools.map((t) => (t.id === e.id ? { ...t, status: e.ok ? 'ok' : 'error', summary: e.summary, ms: e.ms } : t)) }));
        else if (type === 'text') patch((m) => ({ ...m, content: m.content + e.delta }));
        else if (type === 'cart') {
          const { ok: _ok, ...c } = e.cart;
          setCart(c);
        } else if (type === 'preview') {
          setPreview(e.preview);
          patch((m) => ({ ...m, hasPreview: true }));
        }
        else if (type === 'order') {
          setOrder(e.order);
          if (e.order?.status === 'PLACED') {
            announced.current[e.order.orderId] = 'PLACED';
            setPreview(null);
            patch((m) => ({ ...m, orderId: e.order.orderId }));
          }
        }
        else if (type === 'results') patch((m) => ({ ...m, results: [...(m.results ?? []), { kind: e.kind, title: e.title, items: e.items }] }));
        else if (type === 'profile') void refreshAuth(); // delivery address changed in the chat → header, Discover and checkout follow
        else if (type === 'error') patch((m) => ({ ...m, error: e.message }));
        else if (type === 'done') {
          gotDone = true;
          setAwaiting(e.awaiting ?? []);
          patch((m) => {
            const content = m.content || e.message;
            speak(content);
            return { ...m, streaming: false, content };
          });
        }
      }, ctrl.signal);
      // the stream closed without "done" (server restart, proxy timeout): never leave "Genie is working…" spinning
      if (!gotDone) patch((m) => ({ ...m, streaming: false, content: m.content || 'The reply was interrupted. Nothing was ordered — please send your message again.' }));
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') {
        // the user pressed Stop (or switched chats): not an error
        patch((m) => ({ ...m, streaming: false, content: m.content ? `${m.content}\n\n_Stopped._` : '_Stopped._' }));
      } else {
        setError(e);
        patch((m) => ({ ...m, streaming: false }));
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setBusy(false);
      setAck(false);
      void refreshCart();
      void loadHistory();
    }
  };

  const confirmMessage = () => {
    const base = awaiting.includes('high_value_confirmation') && !awaiting.includes('confirmation') ? `yes, I confirm the high value order of ${inr(preview?.pricing?.total)}` : 'yes, place it';
    return preview?.requiresAllergenAcknowledgement ? `${base} — I understand the allergen risk` : base;
  };

  const mic = () => {
    // second tap stops listening (a second start() on a running recogniser throws)
    if (recRef.current) {
      try { recRef.current.stop(); } catch { /* already stopped */ }
      return;
    }
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) return setError(new Error('Voice input is not supported in this browser — use Chrome or Edge, or type your order.'));
    if (!window.isSecureContext) return setError(new Error('Voice input needs a secure (https) page.'));
    const rec = new SR();
    recRef.current = rec;
    rec.lang = 'en-IN';
    rec.interimResults = true;
    rec.continuous = false;
    setHeard('');
    rec.onresult = (ev: any) => {
      let interim = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        if (r.isFinal) setInput((v) => `${v} ${r[0].transcript}`.trim());
        else interim += r[0].transcript;
      }
      setHeard(interim);
    };
    rec.onerror = (ev: any) => {
      setListening(false);
      const msg: Record<string, string> = {
        'not-allowed': 'Microphone permission was denied. Allow it in the browser (icon left of the address bar) and try again.',
        'service-not-allowed': 'Voice input is blocked in this browser.',
        'no-speech': "I didn't hear anything. Tap the mic and speak again.",
        'audio-capture': 'No microphone was found.',
        network: 'Voice input needs an internet connection.',
      };
      if (ev?.error !== 'aborted') setError(new Error(msg[ev?.error] ?? `Voice input failed (${ev?.error ?? 'unknown error'}).`));
    };
    rec.onend = () => {
      setListening(false);
      setHeard('');
      recRef.current = null;
    };
    setError(null);
    setListening(true);
    try {
      rec.start();
    } catch (e) {
      setListening(false);
      recRef.current = null;
      setError(new Error(`Voice input could not start: ${(e as Error).message}`));
    }
  };

  const needsAck = !!preview?.requiresAllergenAcknowledgement;
  const canConfirm = (awaiting.includes('confirmation') || awaiting.includes('high_value_confirmation') || awaiting.includes('allergen_acknowledgement')) && preview?.ok && !busy;

  const previewCard = preview ? (
<div className={`card mt-2 p-4 ${preview.ok ? 'ring-2 ring-brand-200' : ''}`}>
          <div className="mb-1 flex items-center justify-between">
            <div className="text-sm font-bold">Order preview</div>
            {preview.ok ? <span className="chip bg-green-50 text-green-700"><CheckCircle2 className="h-3 w-3" /> Ready</span> : <span className="chip bg-red-50 text-red-700">Needs changes</span>}
          </div>
          <div className="text-xs text-stone-500">{preview.restaurant?.name} · {preview.restaurant?.locality}</div>
          <div className="my-2 space-y-1 text-sm">
            {preview.items?.map((i: any) => (
              <div key={i.dishId} className="flex justify-between gap-2"><span>{i.quantity} × {i.name}</span><span className="shrink-0">{inr(i.lineTotal)}</span></div>
            ))}
          </div>
          <Bill pricing={preview.pricing} />
          {preview.deliveryAddress && <div className="mt-2 text-xs text-stone-600" data-testid="preview-address"><MapPin className="mr-1 inline h-3.5 w-3.5" />Deliver to: {[preview.deliveryAddress.label, preview.deliveryAddress.line1, preview.deliveryAddress.locality, preview.deliveryAddress.city, preview.deliveryAddress.pincode].filter(Boolean).join(', ')}</div>}
          <div className="mt-2 flex items-center gap-1 text-xs text-stone-500"><Clock className="h-3.5 w-3.5" /> Estimated delivery: {etaLabel(preview.etaMinutes, preview.distanceMethod)}{distanceLabel(preview.distanceKm, preview.distanceMethod) ? ` · ${distanceLabel(preview.distanceKm, preview.distanceMethod)}` : ''}</div>
          {preview.violations?.length > 0 && <div className="mt-2 space-y-1">{preview.violations.map((v: any) => <div key={v.code + v.message} className="rounded-lg bg-red-50 px-2 py-1 text-xs text-red-700">{v.message}</div>)}</div>}
          {preview.ok && preview.requiresAllergenAcknowledgement && (
            <label className="mt-3 flex items-start gap-2 rounded-lg bg-amber-50 p-2 text-xs text-amber-900">
              <input type="checkbox" className="mt-0.5" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              <span><AlertTriangle className="mr-1 inline h-3.5 w-3.5" />Allergen info ({[...new Set(preview.unverifiedAllergenDishes.flatMap((u: any) => u.allergens))].join(', ')}) is <b>not verified</b> by the restaurant. I understand the risk.</span>
            </label>
          )}
          {preview.ok && preview.requiresHighValueConfirmation && <div className="mt-2 rounded-lg bg-orange-50 p-2 text-xs text-orange-800">Above ₹{preview.highValueThreshold}: you'll be asked to confirm the amount twice.</div>}
          {canConfirm && (
            <div className="mt-3 flex gap-2">
              <button className="btn-primary flex-1" disabled={needsAck && !ack} onClick={() => send(confirmMessage())}>
                {awaiting.includes('high_value_confirmation') && !awaiting.includes('confirmation') ? `Yes, confirm ${inr(preview.pricing.total)} again` : `Yes, place order · ${inr(preview.pricing.total)}`}
              </button>
              <button className="btn-ghost" onClick={() => send('No, cancel')}>No, cancel</button>
            </div>
          )}
          {canConfirm && <p className="mt-2 text-center text-[11px] text-stone-400">Genie never orders without your explicit confirmation.</p>}
        </div>
  ) : null;

  const lastPreviewIdx = msgs.map((m) => !!m.hasPreview).lastIndexOf(true);
  // long chats: render the latest 40 messages (older ones on request) so typing and streaming stay fast
  const chatStart = showAllMsgs ? 0 : Math.max(0, msgs.length - 40);

  const panel = (
    <div className="space-y-4">
      {order && (
        <div className="card p-4 animate-fade-up">
          <div className="mb-2 flex items-center justify-between">
            <div className="text-sm font-bold">Order {order.orderId}</div>
            <StatusPill status={order.status} />
          </div>
          {order.status !== 'CANCELLED' && (
            <div className="mb-2 flex gap-1">{STATUS_FLOW.map((s) => <div key={s} className={`h-1.5 flex-1 rounded-full ${STATUS_FLOW.indexOf(s) <= STATUS_FLOW.indexOf(order.status) ? 'bg-gradient-to-r from-brand-500 to-chili-500' : 'bg-stone-200'}`} />)}</div>
          )}
          <div className="text-xs text-stone-500">{order.restaurant?.name} · {inr(order.pricing?.total)}{order.status !== 'DELIVERED' && order.status !== 'CANCELLED' ? ` · ~${order.simulatedMinutesRemaining} min left` : ''}</div>
          <Link to={`/orders/${order.orderId}`} className="mt-2 inline-block text-xs font-semibold text-brand-600">Track order →</Link>
        </div>
      )}
      <div className="card p-4">
        <div className="mb-2 flex items-center justify-between text-sm font-bold"><span className="flex items-center gap-2"><ShoppingBag className="h-4 w-4 text-brand-500" /> Live cart</span>{cart?.restaurant && <span className="text-xs font-medium text-stone-500">{cart.restaurant.name}</span>}</div>
        {!cart?.items?.length ? <div className="py-4 text-center text-sm text-stone-400">Empty — ask Genie for something tasty.</div> : (
          <>
            <div className="space-y-1 text-sm">{cart.items.map((i) => <div key={i.dishId} className="flex justify-between gap-2"><span>{i.quantity} × {i.name}</span><span className="shrink-0">{inr(i.lineTotal)}</span></div>)}</div>
            <div className="mt-2 flex justify-between border-t border-stone-100 pt-2 text-sm font-bold"><span>Est. total</span><span>{inr(cart.pricing.total)}</span></div>
            <Link to="/cart" className="mt-2 inline-block text-xs font-semibold text-brand-600">Open cart →</Link>
          </>
        )}
      </div>
    </div>
  );

  return (
    <div className="flex h-full">
      <div className="hidden w-60 shrink-0 flex-col border-r border-stone-100 p-3 xl:flex">
        <button className="btn-ghost mb-3 w-full" onClick={() => nav('/genie')}><MessageSquarePlus className="h-4 w-4" /> New chat</button>
        <div className="label px-1">History</div>
        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto">
          {history.map((c) => (
            <div key={c.conversationId} className={`group flex items-center rounded-lg ${c.conversationId === conversationId ? 'bg-brand-50' : 'hover:bg-stone-50'}`}>
              <button className="min-w-0 flex-1 truncate px-2 py-2 text-left text-sm" onClick={() => nav(`/genie/${c.conversationId}`)}>{c.title}</button>
              <button className="hidden p-2 text-stone-400 hover:text-red-500 group-hover:block" title="Delete" onClick={async () => { await api(`/api/genie/conversations/${c.conversationId}`, { method: 'DELETE' }); if (c.conversationId === conversationId) nav('/genie'); void loadHistory(); }}><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          ))}
          {!history.length && <div className="px-2 text-xs text-stone-400">No conversations yet.</div>}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-stone-100 px-4 py-3">
          <div className="flex items-center gap-2"><div className="grid h-8 w-8 place-items-center rounded-full bg-gradient-to-br from-brand-500 to-chili-500 text-white"><Bot className="h-4 w-4" /></div><div><div className="text-sm font-bold">Genie</div><div className="text-[11px] text-stone-500">Diet: {user?.diet} · {user?.allergens?.length ? `avoids ${user.allergens.join(', ')}` : 'no allergies set'}</div></div></div>
          <div className="flex items-center gap-2">
            {sel && <Link to="/addresses" className="hidden items-center gap-1 rounded-lg px-2 py-1 text-xs text-stone-500 hover:bg-stone-50 sm:flex" title="Genie delivers to your selected address"><MapPin className="h-3.5 w-3.5 text-brand-500" />{sel.label} · {sel.city}</Link>}
            <button className="btn-ghost px-3 py-1.5 xl:hidden" onClick={() => setShowHistory(true)} aria-label="Chat history" data-testid="history-button"><History className="h-4 w-4" /></button>
            <button className="btn-ghost px-3 py-1.5 xl:hidden" onClick={() => nav('/genie')} aria-label="New chat"><MessageSquarePlus className="h-4 w-4" /></button>
            <button className="btn-ghost px-3 py-1.5 lg:hidden" onClick={() => setShowPanel(true)}><ShoppingBag className="h-4 w-4" />{cart?.itemCount ? cart.itemCount : ''}</button>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto max-w-2xl space-y-5">
            {!sel && (
              <div className="flex flex-col items-center gap-3 rounded-2xl border border-brand-200 bg-brand-50/60 p-5 text-center sm:flex-row sm:text-left">
                <MapPin className="h-8 w-8 shrink-0 text-brand-500" />
                <div className="flex-1"><div className="font-bold">Set your delivery location first</div><div className="text-sm text-stone-600">Genie uses it to find restaurants that deliver to you and to estimate delivery time.</div></div>
                <Link to="/addresses?setup=1" className="btn-primary">Add address</Link>
              </div>
            )}
            {!msgs.length && (
              <div className="animate-fade-up py-10 text-center">
                <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-brand-500 to-chili-500 text-white shadow-lg"><Bot className="h-7 w-7" /></div>
                <h2 className="mt-4 text-2xl font-extrabold">What are you craving?</h2>
                <p className="mt-1 text-sm text-stone-500">Tell Genie a dish, cuisine, budget, time and any allergies. You'll always see a preview first.</p>
                <div className="mt-6 flex flex-wrap justify-center gap-2">
                  {usual && (
                    <button onClick={() => send('Order my usual')} className="chip border border-brand-300 bg-brand-50 px-3 py-1.5 text-sm font-semibold text-brand-700" data-testid="usual-chip">
                      🔁 Your usual from {usual.restaurantName}?
                    </button>
                  )}
                  {weather && (
                    <button onClick={() => send(weather.prompt)} className="chip border border-sky-200 bg-sky-50 px-3 py-1.5 text-sm text-sky-800" data-testid="weather-chip">
                      🌦️ {weather.label}: {weather.prompt}
                    </button>
                  )}
                  <button onClick={() => send(tod.prompt)} className="chip border border-stone-200 bg-white px-3 py-1.5 text-sm text-stone-700" data-testid="tod-chip">
                    <Clock className="h-3.5 w-3.5" /> {tod.label}: {tod.prompt}
                  </button>
                </div>
                <div className="mt-4 grid gap-2 sm:grid-cols-2">
                  {EXAMPLES.map((e) => <button key={e} onClick={() => send(e)} className="card px-4 py-3 text-left text-sm text-stone-700 transition hover:border-brand-300 hover:bg-brand-50/50">{e}</button>)}
                </div>
              </div>
            )}
            {chatStart > 0 && <button type="button" className="mx-auto block text-xs font-semibold text-brand-700" onClick={() => setShowAllMsgs(true)}>Show {chatStart} earlier message{chatStart === 1 ? '' : 's'}</button>}
            {msgs.slice(chatStart).map((m, k, _all, i = chatStart + k) =>
              m.role === 'user' ? (
                <div key={m.id} className="ml-auto w-fit max-w-[85%] animate-fade-up rounded-2xl rounded-br-sm bg-gradient-to-r from-brand-500 to-chili-500 px-4 py-2.5 text-[15px] text-white">{m.content}</div>
              ) : (
                <div key={m.id} className="max-w-[92%] animate-fade-up">
                  <ToolTrace tools={m.tools} />
                  <div className="rounded-2xl rounded-bl-sm bg-stone-50 px-4 py-3">
                    {m.content ? <RichText text={m.content} streaming={m.streaming} /> : m.streaming ? <div className="flex items-center gap-2 text-sm text-stone-500"><Spinner /> Genie is working…</div> : null}
                    {m.error && <div className="mt-2 text-xs text-red-600">{m.error}</div>}
                  </div>
                  {!m.streaming && <GenieResults groups={m.results} />}
                  {i === lastPreviewIdx && !m.streaming && previewCard}
                  {m.orderId && <Link to={`/orders/${m.orderId}`} className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-brand-600">Track order {m.orderId} →</Link>}
                </div>
              ),
            )}
            <ErrorBox error={error} />
            <div ref={bottom} />
          </div>
        </div>
        {awaiting.length > 0 && !busy && (
          <div className="mx-auto flex w-full max-w-2xl flex-wrap gap-1.5 px-4 pb-2">
            {(cart?.items?.length ? ['Make it two', 'Find something cheaper', 'Make it less spicy', 'Show more options', 'Remove that item', 'Change my delivery address'] : ['Find fresh fruits under ₹200', 'Restaurants near me', 'Show my cart', 'Change my delivery address']).map((s) => <button key={s} onClick={() => send(s)} className="chip border border-stone-200 bg-white py-1 text-stone-600 hover:border-brand-300">{s}</button>)}
          </div>
        )}
        <form onSubmit={(e) => { e.preventDefault(); void send(input); }} className="border-t border-stone-100 p-3">
          <div className="mx-auto flex max-w-2xl items-end gap-2">
            <textarea rows={1} value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(input); } }} placeholder={listening ? (heard ? `${heard}…` : 'Listening… speak now (tap the mic again to stop)') : 'Ask for any food, fruit, cake, drink or grocery — e.g. 1 kg apples and milk'} className="input max-h-40 min-h-[44px] resize-none py-2.5" />
            <button type="button" onClick={toggleVoice} title={voiceOut ? 'Voice replies on' : 'Voice replies off'} aria-pressed={voiceOut} className={`btn-ghost h-11 px-3 ${voiceOut ? 'border-brand-300 text-brand-600' : ''}`}>{voiceOut ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}</button>
            <button type="button" onClick={mic} title={listening ? 'Stop listening' : 'Voice input'} aria-pressed={listening} data-testid="mic-button" className={`btn-ghost h-11 px-3 ${listening ? 'animate-pulse border-red-400 bg-red-50 text-red-600' : ''}`}><Mic className="h-4 w-4" /></button>
            {busy ? <button type="button" className="btn-ghost h-11 px-3" aria-label="Stop" title="Stop" onClick={() => abortRef.current?.abort()}><X className="h-4 w-4" /></button> : <button className="btn-primary h-11 px-4" disabled={!input.trim()}><Send className="h-4 w-4" /></button>}
          </div>
        </form>
      </div>

      <aside className="hidden w-80 shrink-0 overflow-y-auto border-l border-stone-100 bg-stone-50/50 p-4 lg:block">{panel}</aside>
      {showHistory && (
        <div className="fixed inset-0 z-30 bg-black/30 xl:hidden" onClick={() => setShowHistory(false)}>
          <div className="absolute inset-y-0 left-0 w-[85%] max-w-xs overflow-y-auto bg-white p-4" onClick={(e) => e.stopPropagation()} data-testid="history-drawer">
            <div className="mb-3 flex items-center justify-between"><div className="font-bold">Chat history</div><button onClick={() => setShowHistory(false)} aria-label="Close history"><X className="h-5 w-5" /></button></div>
            <button className="btn-ghost mb-3 w-full" onClick={() => nav('/genie')}><MessageSquarePlus className="h-4 w-4" /> New chat</button>
            <div className="space-y-0.5">
              {history.map((c) => (
                <div key={c.conversationId} className={`flex items-center rounded-lg ${c.conversationId === conversationId ? 'bg-brand-50' : ''}`}>
                  <button className="min-w-0 flex-1 truncate px-2 py-2.5 text-left text-sm" onClick={() => nav(`/genie/${c.conversationId}`)}>{c.title}</button>
                  <button className="p-2 text-stone-400 hover:text-red-500" aria-label={`Delete ${c.title}`} onClick={async () => { await api(`/api/genie/conversations/${c.conversationId}`, { method: 'DELETE' }); if (c.conversationId === conversationId) nav('/genie'); void loadHistory(); }}><Trash2 className="h-4 w-4" /></button>
                </div>
              ))}
              {!history.length && <div className="px-2 text-sm text-stone-500">No conversations yet.</div>}
            </div>
          </div>
        </div>
      )}
      {showPanel && (
        <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setShowPanel(false)}>
          <div className="absolute inset-y-0 right-0 w-[88%] max-w-sm overflow-y-auto bg-white p-4" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex justify-between"><div className="font-bold">Cart & order</div><button onClick={() => setShowPanel(false)}><X className="h-5 w-5" /></button></div>
            {panel}
          </div>
        </div>
      )}
    </div>
  );
}
