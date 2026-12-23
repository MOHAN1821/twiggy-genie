import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import App from './App';
import { AuthProvider } from './lib/auth';
import { CartProvider } from './lib/cart';
import { ToastProvider } from './lib/toast';
import { loadSupportedCities } from './lib/cities';

// the served cities come from the server (.env SUPPORTED_CITIES); render once they are known (2.5 s cap, defaults otherwise)
void loadSupportedCities().finally(() => createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <CartProvider>
          <ToastProvider>
          <App />
          </ToastProvider>
        </CartProvider>
      </AuthProvider>
    </BrowserRouter>
  </StrictMode>,
));
