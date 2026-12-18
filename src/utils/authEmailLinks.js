import { APP_ORIGIN } from './constants';

// These URLs only continue Firebase's built-in account-action flows. Firebase
// Auth still validates the one-time action code and enforces its expiry.
const AUTH_ACTION_ROUTES = Object.freeze({
  verifyEmail: '/verify-email',
  resetPassword: '/login?passwordReset=complete',
});

export function getAuthActionSettings(action, origin = APP_ORIGIN) {
  const route = AUTH_ACTION_ROUTES[action];
  if (!route) throw new Error('Unsupported account email action.');

  let base;
  try {
    base = new URL(origin);
  } catch {
    base = new URL(APP_ORIGIN);
  }
  if (base.protocol !== 'https:' && base.hostname !== 'localhost' && base.hostname !== '127.0.0.1') {
    base = new URL(APP_ORIGIN);
  }
  const url = new URL(route, base.origin);
  return { url: url.toString() };
}
