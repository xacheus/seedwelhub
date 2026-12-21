/* Single root-scoped service worker for Seedwel Hub: Firebase Cloud Messaging
 * AND lightweight app-shell / immutable static / image caching.
 *
 * Why one worker at `/firebase-messaging-sw.js`?
 *   Registering two workers at scope `/` makes them take over each other's pages
 *   and breaks push delivery. Keeping both responsibilities in this one file
 *   (served with `Cache-Control: no-store/no-cache` from vercel.json so updates
 *   reach phones promptly) avoids that conflict.
 *
 * Push / click rules (prevent double notifications and dead clicks):
 *   • `firebase.messaging()` (compat SDK) already registers `push` and
 *     `notificationclick` listeners on `self`. Its `onPush` displays
 *     `payload.notification` itself when no app tab is visible and then calls
 *     `messaging.onBackgroundMessage` AFTERWARDS. Calling `showNotification`
 *     inside `onBackgroundMessage` for those messages displayed EVERY push
 *     TWICE. So `onBackgroundMessage` below NEVER shows a notification when
 *     `payload.notification` exists — it only handles rare pure `data`-only
 *     background pushes (which FCM itself skips).
 *   • We do NOT register our own `notificationclick` listener: FCM's click
 *     listener closes the notification, follows `fcmOptions.link` on the SAME
 *     origin (focusing an open tab or opening a window) and calls
 *     `stopImmediatePropagation()`. Our own listener previously raced with it.
 *     For the rare data-only fallback notification below we embed `FCM_MSG`
 *     with `fcmOptions.link` so FCM's own click handler handles the click too.
 *   • The private FCM/VAPID server key is NEVER present here. Only public Firebase
 *     web config is below.
 */
importScripts('https://www.gstatic.com/firebasejs/11.0.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.0.1/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: 'AIzaSyDLqKqyR5yEDTZHAF0uxVf7bo1gPF9z89E',
  authDomain: 'phiko-trading.firebaseapp.com',
  projectId: 'phiko-trading',
  storageBucket: 'phiko-trading.firebasestorage.app',
  messagingSenderId: '502225836758',
  appId: '1:502225836758:web:6ef2df26362622b359c777',
});

const messaging = firebase.messaging();

// ---------------------------------------------------------------------------
// Pure policy helpers — no side effects, no DOM, testable under `node:vm`.
// Exposed on `self.SeedwelSwPolicy` purely for verification scripts.
// ---------------------------------------------------------------------------
const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_PREFIX = 'seedwel-';
const SHELL_CACHE = 'seedwel-shell-v2';
const STATIC_CACHE = 'seedwel-static-v2';
const MEDIA_CACHE = 'seedwel-media-v2';
const CURRENT_CACHES = [SHELL_CACHE, STATIC_CACHE, MEDIA_CACHE];

const SHELL_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.png',
  '/icon-192.png',
  '/icon-512.png',
];

const BUDGETS = {
  [SHELL_CACHE]: { maxEntries: 12, maxAgeMs: 7 * DAY_MS },
  [STATIC_CACHE]: { maxEntries: 120, maxAgeMs: 30 * DAY_MS },
  [MEDIA_CACHE]: { maxEntries: 120, maxAgeMs: 7 * DAY_MS },
};

// Only same-origin relative paths starting with a single `/` are accepted.
function safeRelativePath(raw) {
  const fallback = '/';
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    if (/^https?:\/\//i.test(raw)) {
      const parsed = new URL(raw, 'https://app.local');
      if (parsed.pathname.startsWith('/')) return `${parsed.pathname}${parsed.search || ''}`;
      return fallback;
    }
    if (raw.startsWith('//') || raw.includes('\\')) return fallback;
    if (raw.startsWith('/')) return raw;
    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * Pure fetch routing decision:
 *   'bypass'   -> do NOT call event.respondWith; browser does normal network
 *   'navigate' -> network-first + cached app-shell fallback when offline
 *   'static'   -> cache-first within age budget (hashed Vite /assets/*, icons)
 *   'media'    -> cache-first within age budget (Cloudinary /image/ transforms)
 */
function classifyRequest(request, origin) {
  try {
    if (!request || request.method !== 'GET') return 'bypass';
    const url = new URL(request.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'bypass';

    // Never touch auth tokens or requests carrying Authorization headers.
    try {
      if (request.headers && typeof request.headers.get === 'function' && request.headers.get('authorization')) {
        return 'bypass';
      }
    } catch {
      return 'bypass';
    }

    const isCloudinaryMedia =
      url.hostname === 'res.cloudinary.com' && url.pathname.includes('/image/');

    if (url.origin !== origin) {
      // ONLY public Cloudinary images may be cached cross-origin. Everything
      // else cross-origin — Firestore (`firestore.googleapis.com`, `/google.firestore.`),
      // FCM, Identity Toolkit, Auth, external APIs — goes straight to network.
      return isCloudinaryMedia ? 'media' : 'bypass';
    }

    // Same-origin API / server endpoints / the SW script itself never cached.
    if (
      url.pathname.startsWith('/api/') ||
      url.pathname === '/api' ||
      url.pathname.startsWith('/__/') ||
      url.pathname === '/firebase-messaging-sw.js'
    ) {
      return 'bypass';
    }

    if (request.mode === 'navigate') return 'navigate';

    // Hashed immutable Vite chunks & prebuilt images/fonts, plus public icons.
    if (
      url.pathname.startsWith('/assets/') ||
      /\.(?:js|css|woff2?|png|webp|jpg|jpeg|svg|ico)$/.test(url.pathname)
    ) {
      return 'static';
    }

    // Everything else (incl. video files, JSON, share endpoints) -> network.
    return 'bypass';
  } catch {
    return 'bypass';
  }
}

function isCacheFresh(cachedAtMs, now, maxAgeMs) {
  if (!Number.isFinite(cachedAtMs) || cachedAtMs <= 0) return false;
  return now - cachedAtMs <= Math.max(0, Number(maxAgeMs) || 0);
}

function responseTimestamp(response) {
  try {
    const date = response?.headers?.get?.('date');
    if (date) {
      const parsed = Date.parse(date);
      if (!Number.isNaN(parsed)) return parsed;
    }
  } catch {
    /* ignore */
  }
  return Date.now();
}

// Pure LRU/index planner used by trimCache AND unit tests.
function planEviction(keys, maxEntries) {
  const excess = Math.max(0, keys.length - maxEntries);
  return keys.slice(0, excess);
}

function isOldSeedwelCache(name) {
  return typeof name === 'string' && name.startsWith(CACHE_PREFIX) && !CURRENT_CACHES.includes(name);
}

// ---------------------------------------------------------------------------
// Runtime cache helpers (only cache HTTP 200 + `response.ok`).
// ---------------------------------------------------------------------------
async function matchFresh(cacheName, request, maxAgeMs) {
  try {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request);
    if (!cached) return undefined;
    if (!isCacheFresh(responseTimestamp(cached), Date.now(), maxAgeMs)) return undefined;
    return cached;
  } catch {
    return undefined;
  }
}

async function storeInCache(cacheName, key, response) {
  if (!response || !response.ok || response.status !== 200) return;
  try {
    const cache = await caches.open(cacheName);
    await cache.put(key, response);
    const budget = BUDGETS[cacheName];
    if (budget) {
      const allKeys = await cache.keys();
      const stale = planEviction(allKeys, budget.maxEntries);
      await Promise.all(stale.map((req) => cache.delete(req)));
    }
  } catch {
    /* quota/private mode — caching is strictly best-effort */
  }
}

async function handleNavigate(request) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      // Keep one canonical shell copy fresh from real network navigations.
      await storeInCache(SHELL_CACHE, '/index.html', response.clone());
    }
    return response;
  } catch (networkError) {
    try {
      const cachedPath = await caches.match(request);
      if (cachedPath) return cachedPath;
      const shellCache = await caches.open(SHELL_CACHE);
      const shell = (await shellCache.match('/index.html')) || (await shellCache.match('/'));
      if (shell) return shell;
    } catch {
      /* fall through */
    }
    return new Response(
      '<!doctype html><meta charset="utf-8"><title>Offline — Seedwel Hub</title><body style="font-family:sans-serif;padding:24px"><h1>You are offline</h1><p>Reconnect to load Seedwel Hub, or pull to refresh once you have signal.</p></body>',
      { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }
}

async function handleCacheFirst(cacheName, request) {
  const budget = BUDGETS[cacheName];
  const cached = await matchFresh(cacheName, request, budget.maxAgeMs);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response && response.ok && response.status === 200) {
      await storeInCache(cacheName, request, response.clone());
    }
    return response;
  } catch (err) {
    // Last resort: expired cached copy still beats a hard failure on metered links.
    try {
      const cache = await caches.open(cacheName);
      const stale = await cache.match(request);
      if (stale) return stale;
    } catch {
      /* ignore */
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// FCM background messages (data-only only — see header comment).
// ---------------------------------------------------------------------------
messaging.onBackgroundMessage((payload) => {
  if (payload && payload.notification) {
    // FCM compat SDK ALREADY called showNotification() for notification messages
    // when no tab is visible. Never display a second one here.
    return undefined;
  }
  const data = (payload && payload.data) || {};
  const path = safeRelativePath(data.url || data.link || data.path || '/notifications');
  const absLink = new URL(path, self.location.origin).href;

  return self.registration.showNotification('Seedwel Hub', {
    body: data.body || data.message || 'You have a new update on Seedwel Hub.',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: 'seedwel-push',
    data: {
      // Wrapping in FCM_MSG lets FCM compat's OWN notificationclick listener
      // open/focus `absLink` on our origin — no competing click listener.
      FCM_MSG: { fcmOptions: { link: absLink }, data },
    },
  });
});

// Expose pure policy surface for verification (harmless in production).
self.SeedwelSwPolicy = {
  CACHE_PREFIX,
  SHELL_CACHE,
  STATIC_CACHE,
  MEDIA_CACHE,
  CURRENT_CACHES,
  SHELL_URLS,
  BUDGETS,
  safeRelativePath,
  classifyRequest,
  isCacheFresh,
  planEviction,
  isOldSeedwelCache,
};

// ---------------------------------------------------------------------------
// Lifecycle + fetch events (fetch never intercepts Firestore/API/POST/push).
// ---------------------------------------------------------------------------
self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(SHELL_CACHE);
        await Promise.all(
          SHELL_URLS.map(async (url) => {
            try {
              const response = await fetch(url, { cache: 'reload' });
              if (response && response.ok) {
                await cache.put(url, response);
              } else {
                await cache.add(url);
              }
            } catch {
              try {
                await cache.add(url);
              } catch {
                /* optional icon unavailable */
              }
            }
          })
        );
      } catch {
        /* shell precache failed — network still works */
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const names = await caches.keys();
        // Delete ONLY superseded `seedwel-*` caches — never touch caches owned
        // by Firebase SDKs or anything outside this app's prefix.
        await Promise.all(
          names.filter((name) => isOldSeedwelCache(name)).map((name) => caches.delete(name))
        );
      } catch {
        /* ignore cache cleanup failure */
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const strategy = classifyRequest(event.request, self.location.origin);
  if (strategy === 'bypass') return; // Let Firestore, /api, POST, auth & videos hit network directly.

  if (strategy === 'navigate') {
    event.respondWith(handleNavigate(event.request));
    return;
  }
  if (strategy === 'static') {
    event.respondWith(handleCacheFirst(STATIC_CACHE, event.request));
    return;
  }
  if (strategy === 'media') {
    event.respondWith(handleCacheFirst(MEDIA_CACHE, event.request));
  }
});
