import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import { useAuth } from './auth';

export interface CartView {
  cartVersion: number;
  restaurant: { restaurantId: string; name: string; city: string; locality: string; isOpen: boolean } | null;
  groupShare?: { token: string; expiresAt: string } | null;
  items: Array<{ dishId: string; name: string; unitPrice: number; quantity: number; lineTotal: number; addedBy?: string | null; spiceLevel: number | null; diet: string | null; safety: { verdict: string; unverifiedAllergens: string[]; reasons: string[] } | null }>;
  itemCount: number;
  pricing: { subtotal: number; gst: number; deliveryFee: number; platformFee: number; packagingFee: number; total: number };
  etaMinutes: number | null;
  distanceKm?: number;
  distanceMethod?: string;
  warnings: string[];
}

interface CartCtx {
  cart: CartView | null;
  refresh: () => Promise<void>;
  setCart: (c: CartView) => void;
  add: (dishId: string, quantity?: number, opts?: { mode?: 'increment' | 'set'; replaceCart?: boolean }) => Promise<CartView>;
}
const Ctx = createContext<CartCtx>(null as any);

export function CartProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [cart, setCart] = useState<CartView | null>(null);
  const refresh = useCallback(async () => {
    if (!user) return setCart(null);
    setCart((await api('/api/cart')).cart);
  }, [user]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const add = async (dishId: string, quantity = 1, opts: { mode?: 'increment' | 'set'; replaceCart?: boolean } = {}) => {
    const r = await api('/api/cart/items', { body: { dishId, quantity, mode: opts.mode ?? 'increment', replaceCart: !!opts.replaceCart } });
    setCart(r.cart);
    return r.cart as CartView;
  };
  return <Ctx.Provider value={{ cart, refresh, setCart, add }}>{children}</Ctx.Provider>;
}
export const useCart = () => useContext(Ctx);
