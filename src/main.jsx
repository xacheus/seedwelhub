import React, { useState } from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import AppIntro from './components/AppIntro';
import { AuthProvider } from './contexts/AuthContext';
import { ToastProvider } from './contexts/ToastContext';
import { NotificationProvider } from './contexts/NotificationContext';
import { LocationProvider } from './contexts/LocationContext';
import { CartProvider } from './contexts/CartContext';
import ErrorBoundary from './components/ErrorBoundary';
import './index.css';

// Register the app service worker (safe even when unsupported). The same worker
// file also powers Firebase Cloud Messaging, so this single registration gives
// every visitor the offline app shell + image cache (big data saver on repeat
// visits) without conflicting with push notifications. We wait for `load` so it
// never competes with first paint, and only do it in production builds to keep
// the dev server's hot-reload behaviour clean.
if ('serviceWorker' in navigator && typeof import.meta !== 'undefined' && import.meta.env?.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/firebase-messaging-sw.js').catch(() => {
      /* SW is a progressive enhancement — the app works fully without it */
    });
  });
}

// Deep-link restoration. If a static host (or the 404.html fallback) bounced a
// direct URL like /messages/group/123 back to "/", we replay the original path
// into the SPA router so a refresh lands on the same screen instead of home.
function restoreDeepLink() {
  try {
    const target = sessionStorage.getItem('seedwel:redirect');
    if (!target) return;
    sessionStorage.removeItem('seedwel:redirect');
    if (target.startsWith('/') && !target.startsWith('//') && target !== '/') {
      window.history.replaceState(null, '', target);
    }
  } catch {
    /* storage unavailable — ignore, the app still loads at "/" */
  }
}
restoreDeepLink();

function Root() {
  const [introDone, setIntroDone] = useState(() => {
    try {
      return sessionStorage.getItem('seedwel:intro-seen') === 'true';
    } catch {
      return true;
    }
  });

  const finishIntro = () => {
    try {
      sessionStorage.setItem('seedwel:intro-seen', 'true');
    } catch {
      // The intro is decorative; storage restrictions must never block the app.
    }
    setIntroDone(true);
  };

  return (
    <>
      {!introDone && <AppIntro onDone={finishIntro} />}
      <BrowserRouter>
        <ToastProvider>
          <AuthProvider>
            <NotificationProvider>
              <LocationProvider>
                <CartProvider>
                  <App />
                </CartProvider>
              </LocationProvider>
            </NotificationProvider>
          </AuthProvider>
        </ToastProvider>
      </BrowserRouter>
    </>
  );
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Root />
    </ErrorBoundary>
  </React.StrictMode>
);
