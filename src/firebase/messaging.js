import { app } from './config';

// Keep the FCM SDK out of the initial JavaScript graph. Messaging is only
// needed for signed-in foreground updates or the notification settings page;
// guests should not have to download it before they can browse the marketplace.
let messagingModulePromise = null;

function loadMessagingModule() {
  if (!messagingModulePromise) {
    messagingModulePromise = import('firebase/messaging').catch(() => null);
  }
  return messagingModulePromise;
}

// The public VAPID key is configured client-side. The corresponding private key
// must live server-side (in the Firebase project settings) and is never placed
// in React source, public/, GitHub, HTML or browser storage.
export const VAPID_PUBLIC_KEY =
  import.meta.env.VITE_FIREBASE_VAPID_PUBLIC_KEY ||
  'BIs1W4xzjAB4UHcpZN4GS7PkOGpyo_jX-KPyvFWGmery1aoG_SG12JE5X_7U5sxH-M-V8WdrebjDqfRGPxIrs10';

// Cache the messaging instance (only created when the browser supports it).
let messagingInstance = null;

let messagingSupportedPromise = null;

export function messagingSupported() {
  if (!messagingSupportedPromise) {
    messagingSupportedPromise = loadMessagingModule().then((module) =>
      module ? module.isSupported().catch(() => false) : false
    );
  }
  return messagingSupportedPromise;
}

export async function getMessagingInstance() {
  const [module, supported] = await Promise.all([
    loadMessagingModule(),
    messagingSupported(),
  ]);
  if (!module || !supported) return null;
  if (!messagingInstance) {
    messagingInstance = module.getMessaging(app);
  }
  return messagingInstance;
}

// Registers the service worker, requests permission and retrieves the FCM token.
export async function requestNotificationPermission() {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { ok: false, reason: 'unsupported' };
  }
  const permission = await Notification.requestPermission();
  return { ok: permission === 'granted', permission };
}

export async function getFirebaseMessagingToken() {
  const [module, messaging] = await Promise.all([
    loadMessagingModule(),
    getMessagingInstance(),
  ]);
  if (!module || !messaging) return { ok: false, reason: 'unsupported' };
  if (!VAPID_PUBLIC_KEY) return { ok: false, reason: 'no-vapid-key' };

  try {
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    }
    const currentToken = await module.getToken(messaging, {
      vapidKey: VAPID_PUBLIC_KEY,
    });
    if (currentToken) {
      return { ok: true, token: currentToken };
    }
    return { ok: false, reason: 'no-token' };
  } catch (error) {
    // The app must never break because push messaging is unavailable.
    console.warn('FCM token error:', error.message || error);
    return { ok: false, reason: 'error' };
  }
}

export function subscribeToForegroundMessages(handler) {
  // Resolve lazily; onMessage needs a ready instance. The returned function
  // cancels the pending setup and unsubscribes as soon as it becomes available.
  let unsubscribe = () => {};
  let cancelled = false;
  Promise.all([getMessagingInstance(), loadMessagingModule()])
    .then(([instance, module]) => {
      if (cancelled || !instance || !module) return;
      unsubscribe = module.onMessage(instance, handler);
    })
    .catch(() => {});
  return () => {
    cancelled = true;
    unsubscribe();
  };
}

export function friendlyNotificationError() {
  return 'Notifications are not available in your browser.';
}
