import { DeviceHome } from './DeviceHome';
import { androidDevice } from './services/deviceInference';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { installApiBaseUrl } from './services/apiBase';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ThemeProvider } from './context/ThemeContext';
import { GlobalNavigationShell } from './components/BackButton';
import 'leaflet/dist/leaflet.css';
import './styles/index.css';
import './styles/cinematicBackdrop.css';
import './styles/avengersVfx.css';
import './styles/theme.css';
import { startAutoSync } from './offline/autoSync';

installApiBaseUrl();
const localHome = androidDevice && !location.search.includes('portal');
if(!localHome) startAutoSync();

// Register Service Worker for PWA Offline Caching (Production only)
if (!androidDevice && 'serviceWorker' in navigator) {
  if (import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js')
        .then((reg) => {
          console.log('[PWA] Service worker registered with scope:', reg.scope);
        })
        .catch((err) => {
          console.warn('[PWA] Service worker registration failed:', err);
        });
    });
  } else {
    // In dev mode, unregister any lingering service workers and purge caches to avoid stale shell
    navigator.serviceWorker.getRegistrations().then((registrations) => {
      for (const registration of registrations) {
        registration.unregister();
      }
    });
    if ('caches' in window) {
      caches.keys().then((keys) => {
        for (const key of keys) {
          caches.delete(key);
        }
      });
    }
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      {localHome ? <DeviceHome /> : <ThemeProvider>
          <GlobalNavigationShell>
            <App />
          </GlobalNavigationShell>
      </ThemeProvider>}
    </ErrorBoundary>
  </React.StrictMode>
);
