import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { ApiError } from './api';

type Kind = 'success' | 'error' | 'info';
interface Toast { id: number; kind: Kind; text: string; }
const Ctx = createContext<{ toast: (kind: Kind, text: string) => void; toastError: (e: unknown, fallback?: string) => void }>({ toast: () => {}, toastError: () => {} });

/** Small accessible toast stack (aria-live) for action feedback: add to cart, payments, saves… */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const toast = useCallback((kind: Kind, text: string) => {
    const id = Date.now() + Math.random();
    setItems((xs) => [...xs.slice(-3), { id, kind, text }]);
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3000);
  }, []);
  const toastError = useCallback((e: unknown, fallback = 'Something went wrong') => toast('error', e instanceof ApiError || e instanceof Error ? e.message : fallback), [toast]);
  return (
    <Ctx.Provider value={{ toast, toastError }}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-20 z-[100] flex flex-col items-center gap-2 px-4 md:bottom-6 md:items-end md:pr-6" data-testid="toasts">
        {items.map((t) => (
          <div key={t.id} role={t.kind === 'error' ? 'alert' : 'status'} className={`pointer-events-auto flex max-w-sm items-start gap-2 rounded-xl px-4 py-3 text-sm shadow-lg animate-fade-up ${t.kind === 'success' ? 'bg-stone-900 text-white' : t.kind === 'error' ? 'bg-red-600 text-white' : 'bg-white text-stone-800 ring-1 ring-stone-200'}`}>
            {t.kind === 'success' ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-green-400" /> : t.kind === 'error' ? <XCircle className="mt-0.5 h-4 w-4 shrink-0" /> : <Info className="mt-0.5 h-4 w-4 shrink-0 text-brand-500" />}
            <span className="flex-1">{t.text}</span>
            <button aria-label="Dismiss" onClick={() => setItems((xs) => xs.filter((x) => x.id !== t.id))}><X className="h-4 w-4 opacity-70" /></button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
export const useToast = () => useContext(Ctx);
