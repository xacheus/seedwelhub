import React, { useEffect, useState } from 'react';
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
import { resetPasswordRouteFor, RESET_PASSWORD_PAGE } from './utils/passwordReset';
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

// Password-reset links must open the form that redeems their code. Firebase
// sends the visitor back to the "continue URL"; depending on the host that URL
// can arrive at "/", "/login", or be bounced through 404.html. Whatever path
// the code turns up on, the address bar is rewritten — before the router reads
// it — to /reset-password, so the one-time code is redeemed in the app and is
// never left in the URL of an unrelated screen.
function normalisePasswordResetLink() {
  try {
    const search = window.location.search;
    const target = resetPasswordRouteFor(window.location.pathname, search);
    if (target) {
      window.history.replaceState(null, '', target);
      return;
    }
    // Already on the right screen, but the link was typed with a trailing
    // slash or in capitals: one canonical address for the same thing.
    const path = String(window.location.pathname || '').replace(/\/+$/, '') || '/';
    if (path.toLowerCase() === RESET_PASSWORD_PAGE && window.location.pathname !== RESET_PASSWORD_PAGE) {
      window.history.replaceState(null, '', RESET_PASSWORD_PAGE + window.location.search + window.location.hash);
    }
  } catch {
    /* history unavailable — the router-level redirect in App still applies */
  }
}
normalisePasswordResetLink();

// The opening titles are a once-per-session welcome on the home page:
//
//   - Repeat opens in the same session: never play again.
//   - Deep links (shared product / order / message / verification email /
//     password-reset link): the titles belong to the front door, so `/…`
//     destinations open at once.
//   - `prefers-reduced-motion: reduce`: start with the titles off instead of
//     mounting them only to dismiss them. The preference is watched live, so
//     turning reduced motion on mid-intro dismisses it immediately.
//   - Storage blocked: play once in memory and never block the app.
const INTRO_SEEN_KEY = 'seedwel:intro-seen';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function isHomePath() {
  try {
    // The welcome titles belong to the front door. A password-reset link that
    // lands on "/" (for example after a static host rewrote it) is a
    // destination too — the person came here to choose a new password.
    if (resetPasswordRouteFor(window.location.pathname, window.location.search)) return false;
    return window.location.pathname === '/';
  } catch {
    return true; // no location to inspect — treat as home
  }
}

function prefersReducedMotion() {
  try {
    return Boolean(window.matchMedia?.(REDUCED_MOTION).matches);
  } catch {
    return false;
  }
}

function introSeenThisSession() {
  try {
    return sessionStorage.getItem(INTRO_SEEN_KEY) === 'true';
  } catch {
    return false;
  }
}

function Root() {
  // Decide on the very first render: reduced-motion users never mount the
  // overlay at all, so there is no flash of a splash they did not ask for.
  const [introDone, setIntroDone] = useState(
    () => introSeenThisSession() || !isHomePath() || prefersReducedMotion()
  );

  // If reduced motion becomes the preference while the titles are playing,
  // dismiss them right away.
  useEffect(() => {
    if (introDone || typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(REDUCED_MOTION);
    const onChange = (event) => {
      if (!event.matches) return;
      setIntroDone(true);
      try {
        sessionStorage.setItem(INTRO_SEEN_KEY, 'true');
      } catch {
        /* storage unavailable — in-memory state is enough */
      }
    };
    if (query.addEventListener) query.addEventListener('change', onChange);
    else query.addListener?.(onChange);
    return () => {
      if (query.removeEventListener) query.removeEventListener('change', onChange);
      else query.removeListener?.(onChange);
    };
  }, [introDone]);

  const finishIntro = () => {
    // The component already faded out; unmount it and remember this session.
    try {
      sessionStorage.setItem(INTRO_SEEN_KEY, 'true');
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
