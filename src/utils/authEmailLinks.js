import { APP_ORIGIN } from './constants.js';
import { appUrl, RESET_PASSWORD_PAGE } from './passwordReset.js';

// Continue-URLs for the two account mails Firebase Auth sends on our behalf.
//
// Firebase still validates the one-time action code and enforces its expiry;
// these URLs only decide which Seedwel Hub screen the visitor comes back to.
// They are always built from the canonical app origin, never from the host the
// page happens to be served from, so a link in a mail is the same whichever
// device — or whichever deployment — asked for it.
//
//   verifyEmail   → the branded six-digit verification screen.
//   resetPassword → Firebase's own hosted action handler (the reset mail
//                   already points there). The handler is told to continue to
//                   the in-app screen that redeems the one-time code, so the
//                   new password is chosen on a Seedwel Hub page; that screen
//                   then hands over to the log-in banner
//                   (`/login?passwordReset=complete`).
const AUTH_ACTION_ROUTES = Object.freeze({
  verifyEmail: '/verify-email',
  resetPassword: RESET_PASSWORD_PAGE,
});

export function getAuthActionSettings(action, origin = APP_ORIGIN) {
  const route = AUTH_ACTION_ROUTES[action];
  if (!route) throw new Error('Unsupported account email action.');
  return { url: appUrl(route, origin) };
}
