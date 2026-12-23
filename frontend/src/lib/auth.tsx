import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, ApiError, tokenStore } from './api';

export interface Address {
  id: string;
  type: 'home' | 'work' | 'other';
  label: string;
  house: string;
  building: string;
  street: string;
  landmark: string;
  locality: string;
  city: string;
  state: string;
  pincode: string;
  line1: string;
  lat: number | null;
  lng: number | null;
  fromGeolocation: boolean;
  instructions?: string;
  isDefault: boolean;
}

export interface User {
  id: string;
  email: string | null;
  emailVerified?: boolean;
  hasPassword?: boolean;
  phone?: string | null;
  defaultAddressId?: string | null;
  name: string;
  diet: string;
  allergens: string[];
  defaultBudget: number;
  city: string;
  addresses: Address[];
  selectedAddressId: string | null;
}

export const selectedAddress = (u: User | null) => (u ? u.addresses.find((a) => a.id === u.selectedAddressId) ?? null : null);
export const addressLine = (a: Address) => [a.house, a.building, a.street, a.line1 && !a.house && !a.street ? a.line1 : '', a.locality, a.city].filter(Boolean).join(', ');
/** Readable multi-line address (Swiggy style): flat/building · street & landmark · area & city · state – pincode. */
export const addressLines = (a: Address): string[] =>
  [
    [a.house, a.building].filter(Boolean).join(', ') || (!a.street ? a.line1 : ''),
    [a.street, a.landmark ? (/^near\b/i.test(a.landmark) ? a.landmark : `Near ${a.landmark}`) : ''].filter(Boolean).join(', '),
    [a.locality, a.city].filter(Boolean).join(', '),
    [a.state, a.pincode].filter(Boolean).join(' – '),
  ].filter(Boolean) as string[];
export const addressShort = (a: Address) => [a.locality || a.street || a.building, a.city].filter(Boolean).join(', ');

export interface EmailDelivery {
  delivery: 'email' | 'dev' | 'none';
  devLink?: string;
  notice?: string;
}
export interface RegisterResult {
  user: User;
  /** false when the server requires email verification before the first login */
  signedIn: boolean;
  verificationRequired: boolean;
  verification: EmailDelivery;
}

interface AuthCtx {
  user: User | null;
  loading: boolean;
  /** set when the session could not be checked (network error / 5xx) — the token is kept */
  sessionError: string | null;
  login: (email: string, password: string) => Promise<User>;
  register: (body: Record<string, unknown>) => Promise<RegisterResult>;
  verifyOtp: (phone: string, code: string, name?: string) => Promise<{ user: User; isNewUser: boolean }>;
  logout: () => Promise<void>;
  setUser: (u: User) => void;
  refresh: () => Promise<void>;
}

const Ctx = createContext<AuthCtx>(null as any);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionError, setSessionError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!tokenStore.get()) {
      setUser(null);
      setLoading(false);
      return;
    }
    try {
      setUser((await api('/api/auth/me')).user);
      setSessionError(null);
    } catch (e) {
      // Only a real 401 (expired / revoked token) signs the user out. A network error or a 500 keeps the
      // session: the page shows the error and the next refresh tries again.
      if (e instanceof ApiError && e.status === 401) {
        tokenStore.clear();
        setUser(null);
        setSessionError(null);
      } else setSessionError((e as Error)?.message || "Couldn't reach the server");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onUnauth = () => {
      tokenStore.clear();
      setUser(null);
    };
    window.addEventListener('twiggy:unauthorized', onUnauth);
    return () => window.removeEventListener('twiggy:unauthorized', onUnauth);
  }, [refresh]);

  const login = async (email: string, password: string) => {
    const r = await api('/api/auth/login', { body: { email, password } });
    tokenStore.set(r.token);
    setUser(r.user);
    return r.user as User;
  };
  const register = async (body: Record<string, unknown>): Promise<RegisterResult> => {
    const r = await api('/api/auth/register', { body });
    if (r.token) {
      tokenStore.set(r.token);
      setUser(r.user);
    }
    return { user: r.user, signedIn: !!r.token, verificationRequired: !!r.verificationRequired, verification: r.verification ?? { delivery: 'none' } };
  };
  const verifyOtp = async (phone: string, code: string, name?: string) => {
    const r = await api('/api/auth/otp/verify', { body: { phone, code, ...(name ? { name } : {}) } });
    tokenStore.set(r.token);
    setUser(r.user);
    return { user: r.user as User, isNewUser: !!r.isNewUser };
  };
  const logout = async () => {
    // Forget the token locally first so no request runs with it while the server revokes it.
    const token = tokenStore.get();
    tokenStore.clear();
    setUser(null);
    if (token) await api('/api/auth/logout', { method: 'POST', token }).catch(() => {});
  };
  return <Ctx.Provider value={{ user, loading, sessionError, login, register, verifyOtp, logout, setUser, refresh }}>{children}</Ctx.Provider>;
}

export const useAuth = () => useContext(Ctx);
