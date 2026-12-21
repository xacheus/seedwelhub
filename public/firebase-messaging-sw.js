/* Firebase Cloud Messaging service worker.
 *
 * The private FCM/VAPID server key is NEVER present in this file or anywhere in
 * the client bundle. This worker only handles incoming push events and
 * notification clicks using the message payload.
 */
importScripts('https://www.gstatic.com/firebasejs/11.0.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/11.0.1/firebase-messaging-compat.js');

// Public configuration used by the client to subscribe to the project. None of
// these values are secret.
firebase.initializeApp({
  apiKey: 'AIzaSyDLqKqyR5yEDTZHAF0uxVf7bo1gPF9z89E',
  authDomain: 'phiko-trading.firebaseapp.com',
  projectId: 'phiko-trading',
  storageBucket: 'phiko-trading.firebasestorage.app',
  messagingSenderId: '502225836758',
  appId: '1:502225836758:web:6ef2df26362622b359c777',
});

const messaging = firebase.messaging();

// Only allow same-origin relative paths (or absolute URLs on this origin).
// Prevents a crafted push payload from opening an external site on click.
function safeNotificationUrl(raw) {
  const fallback = '/';
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    // Absolute URL — must match this origin.
    if (/^https?:\/\//i.test(raw)) {
      const target = new URL(raw);
      if (target.origin === self.location.origin) {
        return target.pathname + target.search + target.hash;
      }
      return fallback;
    }
    // Protocol-relative or backslash tricks → reject.
    if (raw.startsWith('//') || raw.includes('\\')) return fallback;
    // Relative path only.
    if (raw.startsWith('/')) return raw;
    return fallback;
  } catch {
    return fallback;
  }
}

messaging.onBackgroundMessage((payload) => {
  const { notification, data } = payload || {};
  const title = notification?.title || 'Seedwel Hub';
  const body = notification?.body || 'You have a new notification.';
  const url = safeNotificationUrl(data?.url);
  const tag = data?.url ? 'seedwel-notification' : 'seedwel-default';

  self.registration.showNotification(title, {
    body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    data: { url },
    tag,
  });
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = safeNotificationUrl(event.notification?.data?.url);
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          if (typeof client.navigate === 'function') {
            return client.navigate(url).then((c) => (c && c.focus ? c.focus() : client.focus()));
          }
          return client.focus();
        }
      }
      return clients.openWindow(url);
    })
  );
});

// ===========================================================================
// App-shell + media caching (low-data / offline support).
//
// This worker doubles as the app's service worker. Keeping the caching logic in
// the SAME root-scoped worker as Firebase Messaging is deliberate: registering a
// second root-scoped SW would fight FCM for control of the page and break push
// notifications. A single worker handles both.
//
// Strategy:
//   • App shell (HTML, manifest, icons) is precached and served network-first
//     for navigations, with the cached shell as the offline fallback — so the
//     marketplace opens even with no signal.
//   • Cloudinary images are cached-first (stale-while-revalidate) so product,
//     business and avatar photos are not re-downloaded on every visit.
//   • Hashed build assets (/assets/*) are immutable and cached-first.
//   • Cross-origin API/Firestore requests are left untouched (handled by the
//     network) so live data always stays fresh.
// ===========================================================================

const CACHE_NAME = 'seedwel-assets-v1';
const SHELL_URLS = [
  '/',
  '/index.html',
  '/manifest.json',
  '/favicon.png',
  '/icon-192.png',
  '/icon-512.png',
];
// Cap cached images so a long browsing session cannot exhaust storage quota.
const MAX_CACHED_MEDIA = 200;

async function cachePut(request, response) {
  if (!response) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response);
    // Evict oldest media entries once we pass the cap.
    const keys = await cache.keys();
    if (keys.length > MAX_CACHED_MEDIA) {
      const stale = keys
        .filter((k) => /res\.cloudinary\.com|^\/assets\//.test(k.url))
        .slice(0, keys.length - MAX_CACHED_MEDIA);
      await Promise.all(stale.map((k) => cache.delete(k)));
    }
  } catch {
    /* quota or serialization error — ignore, the network copy still works */
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => Promise.allSettled(SHELL_URLS.map((u) => cache.add(u).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const isNavigation = request.mode === 'navigate';

  // Navigations: network-first, fall back to the cached app shell when offline.
  if (isNavigation) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) cachePut('/index.html', response.clone());
          return response;
        })
        .catch(() => caches.match(request) || caches.match('/index.html'))
    );
    return;
  }

  // Cloudinary media: cache-first with background refresh (stale-while-revalidate).
  if (url.hostname === 'res.cloudinary.com') {
    event.respondWith(
      caches.match(request).then((cached) => {
        const network = fetch(request)
          .then((response) => {
            cachePut(request, response.clone());
            return response;
          })
          .catch(() => cached);
        return cached || network;
      })
    );
    return;
  }

  // Same-origin immutable build assets: cache-first with background refresh.
  if (url.origin === self.location.origin && url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const network = fetch(request)
          .then((response) => {
            if (response && response.status === 200) cachePut(request, response.clone());
            return response;
          })
          .catch(() => cached);
        return cached || network;
      })
    );
    return;
  }

  // Everything else (API, Firestore, etc.) goes straight to the network.
});
