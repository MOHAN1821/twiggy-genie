import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bell, CheckCheck, Trash2 } from 'lucide-react';
import { api, streamSse } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useToast } from '../lib/toast';

/**
 * Persisted notifications (server: /api/notifications), refreshed live from the order SSE stream and every 30 s.
 * New order/payment events also show a toast, outside Genie chat.
 */
export default function NotificationBell() {
  const { user } = useAuth();
  const { toast } = useToast();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<{ unread: number; notifications: any[] }>({ unread: 0, notifications: [] });
  const seen = useRef<Set<string> | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await api('/api/notifications?limit=30');
      if (seen.current) for (const n of r.notifications) if (!seen.current.has(n.id) && !n.read) toast('info', `${n.title} — ${n.body}`);
      seen.current = new Set(r.notifications.map((n: any) => n.id));
      setData(r);
    } catch {
      /* signed out or offline */
    }
  }, [toast]);

  useEffect(() => {
    if (!user) return;
    void load();
    const ctrl = new AbortController();
    // live: any order/payment event for this user → reload (the server already wrote the notification)
    streamSse('/api/orders/stream', undefined, (type) => type === 'order' && setTimeout(() => void load(), 400), ctrl.signal).catch(() => {});
    const t = setInterval(() => void load(), 30_000);
    return () => {
      ctrl.abort();
      clearInterval(t);
    };
  }, [user, load]);
  useEffect(() => {
    const close = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const act = async (path: string, method = 'POST') => setData(await api(path, { method }));
  return (
    <div className="relative" ref={box}>
      <button aria-label={`Notifications${data.unread ? `, ${data.unread} unread` : ''}`} className="relative rounded-lg border border-stone-200 p-2 text-stone-600 hover:bg-stone-50" onClick={() => setOpen(!open)} data-testid="bell">
        <Bell className="h-4 w-4" />
        {data.unread > 0 && <span className="absolute -right-1.5 -top-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white" data-testid="bell-count">{data.unread > 99 ? '99+' : data.unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 top-full z-50 mt-2 w-80 max-w-[90vw] rounded-2xl border border-stone-200 bg-white p-2 shadow-xl" role="dialog" aria-label="Notifications">
          <div className="flex items-center justify-between px-2 pb-1">
            <span className="text-sm font-bold">Notifications</span>
            <div className="flex gap-1">
              <button title="Mark all as read" aria-label="Mark all as read" className="rounded p-1 text-stone-500 hover:bg-stone-100" disabled={!data.unread} onClick={() => void act('/api/notifications/read-all')}><CheckCheck className="h-4 w-4" /></button>
              <button title="Clear all" aria-label="Clear all notifications" className="rounded p-1 text-stone-500 hover:bg-stone-100" disabled={!data.notifications.length} onClick={() => window.confirm('Clear all notifications?') && void act('/api/notifications', 'DELETE')}><Trash2 className="h-4 w-4" /></button>
            </div>
          </div>
          <div className="max-h-96 overflow-y-auto">
            {data.notifications.map((n) => (
              <button
                key={n.id}
                className={`block w-full rounded-xl px-3 py-2 text-left hover:bg-stone-50 ${n.read ? '' : 'bg-brand-50/60'}`}
                onClick={async () => {
                  if (!n.read) await act(`/api/notifications/${n.id}/read`);
                  setOpen(false);
                  if (n.link) nav(n.link);
                }}
              >
                <div className="flex items-center gap-2 text-sm font-semibold">{!n.read && <span className="h-2 w-2 rounded-full bg-brand-500" />}{n.title}</div>
                <div className="text-xs text-stone-500">{n.body}</div>
                <div className="text-[10px] text-stone-400">{new Date(n.createdAt).toLocaleString()}</div>
              </button>
            ))}
            {!data.notifications.length && <div className="px-3 py-6 text-center text-sm text-stone-500">No notifications yet. Order updates will appear here. <Link to="/discover" className="font-semibold text-brand-700" onClick={() => setOpen(false)}>Browse food</Link></div>}
          </div>
        </div>
      )}
    </div>
  );
}
