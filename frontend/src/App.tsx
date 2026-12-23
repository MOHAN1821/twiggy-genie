import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import Layout from './components/Layout';
import { Spinner } from './components/ui';
import { useAuth } from './lib/auth';
import { tokenStore } from './lib/api';
import Landing from './pages/Landing';
import { ForgotPassword, Login, Register, ResetPassword, VerifyEmail } from './pages/Auth';
import Genie from './pages/Genie';
import Discover from './pages/Discover';
import RestaurantPage from './pages/Restaurant';
import MenuPage from './pages/Menu';
import CartPage from './pages/Cart';
import Checkout from './pages/Checkout';
import OrderTrack from './pages/OrderTrack';
import Orders from './pages/Orders';
import Profile from './pages/Profile';
import Addresses from './pages/Addresses';
import GroupPage from './pages/Group';
import PayPage from './pages/Pay';
import OrderConfirmed from './pages/OrderConfirmed';

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading, sessionError, refresh } = useAuth();
  const loc = useLocation();
  if (loading) return <div className="grid h-full place-items-center"><Spinner className="h-6 w-6 text-brand-500" /></div>;
  if (!user && sessionError && tokenStore.get()) {
    // signed in, but the server could not be reached: keep the session and offer a retry (not the login page)
    return (
      <div className="grid h-full place-items-center p-6" data-testid="session-retry">
        <div className="card max-w-sm p-6 text-center">
          <div className="text-lg font-bold">Couldn't reach Twiggy</div>
          <p className="mt-1 text-sm text-stone-600">You're still signed in. Check your connection and try again.</p>
          <button className="btn-primary mt-4" onClick={() => void refresh()}>Retry</button>
        </div>
      </div>
    );
  }
  if (!user) {
    // remember a group-order link so new users land back on it after sign-up + address setup
    if (loc.pathname.startsWith('/group/')) sessionStorage.setItem('twiggy.next', loc.pathname);
    return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/verify-email" element={<VerifyEmail />} />
      <Route element={<RequireAuth><Layout /></RequireAuth>}>
        <Route path="/genie" element={<Genie />} />
        <Route path="/genie/:conversationId" element={<Genie />} />
        <Route path="/discover" element={<Discover />} />
        <Route path="/restaurants/:id" element={<RestaurantPage />} />
        <Route path="/restaurants/:id/menu" element={<MenuPage />} />
        <Route path="/cart" element={<CartPage />} />
        <Route path="/checkout" element={<Checkout />} />
        <Route path="/orders" element={<Orders />} />
        <Route path="/orders/:id" element={<OrderTrack />} />
        <Route path="/orders/:id/pay" element={<PayPage />} />
        <Route path="/orders/:id/confirmed" element={<OrderConfirmed />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/addresses" element={<Addresses />} />
        <Route path="/group/:token" element={<GroupPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
