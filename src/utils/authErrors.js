// Friendly, *actionable* Firebase Authentication error copy.
//
// Why this module exists: the sign-in form used to fall back to the same
// "Something went wrong. Please try again." line for every error code it did
// not know. Most of the codes it did not know are not about the password at
// all — they are project-configuration failures (a disabled sign-in provider,
// an origin that is not an Authorized domain, API-key restrictions) where
// retrying can never help and the user has no idea what to change.
//
// Each known code now carries:
//   message — plain-language, safe to show to any user (never a raw code),
//   kind    — a coarse bucket the UI/diagnostics can reason about,
//   hint    — fix-it guidance for the developer console, never shown in the UI.
//
// This module is deliberately free of Firebase imports so it can be unit
// tested in Node without initialising a Firebase app.

// The last resort, for a failure that carried no code at all. Kept as it was
// so callers that compare against it still work.
export const GENERIC_AUTH_MESSAGE = 'Something went wrong. Please try again.';
// What every device says when a request for a password reset failed and
// carried no sentence of its own that a person can read (see the
// forgot-password screen): plain words, and when to try again.
export const RESET_TRY_AGAIN_MESSAGE = 'Could not send the reset email. Please try again in a few minutes.';
// The password-reset email could not be sent. This is the safe line for the
// reset screens themselves; every failure is additionally classified by
// `src/utils/passwordReset.js`, which says more about each cause.
export const RESET_UNAVAILABLE_MESSAGE =
  'The reset email could not be sent right now. Please try again in a moment.';
// What every device says when the mail service could not send the six-digit
// reset code (not configured, or could not deliver). Kept here, and not only
// in the Firebase module, because the reset screen says the same sentence to
// a person whose link was sent in its place and has since been refused (see
// `ResetPasswordPage`).
export const RESET_CODE_MAIL_UNAVAILABLE_MESSAGE =
  'The email service could not send the code. Please try again in a few minutes.';
// Shown when Firebase answers with a code this app has not met before. It is
// plain language and tells the person what to do next, so a new code can
// never put the dead-end line back in front of a user — which is exactly how
// "Could not send reset email." came to be reported in the first place. The
// raw code reaches the developer through `hint` and the console log only.
export const UNKNOWN_AUTH_MESSAGE =
  'We could not complete that request right now. Please try again in a moment — if it keeps happening, contact Seedwel support.';
export const NETWORK_AUTH_MESSAGE =
  'Network problem. Please check your connection and retry.';
// Same bucket, neutral wording, for flows that are not a sign-in (sending an
// email, redeeming a link). The reset screens use this one.
export const NETWORK_GENERIC_MESSAGE =
  'No internet connection. Please check your connection and try again — nothing was sent, so it is safe to retry.';

const ENTRIES = {
  // ---- Credentials -------------------------------------------------------
  'auth/invalid-email': {
    kind: 'credentials',
    message: 'Please enter a valid email address.',
  },
  'auth/missing-email': {
    kind: 'credentials',
    message: 'Please enter your email address.',
  },
  'auth/missing-password': {
    kind: 'credentials',
    message: 'Please enter your password.',
  },
  'auth/wrong-password': {
    kind: 'credentials',
    message: 'Incorrect email/password. Please try again.',
  },
  'auth/user-not-found': {
    kind: 'credentials',
    message: 'Account not found. Please check your email address.',
  },
  'auth/invalid-credential': {
    kind: 'credentials',
    message: 'Incorrect email/password. Please try again.',
  },
  'auth/invalid-login-credentials': {
    kind: 'credentials',
    message: 'Incorrect email/password. Please try again.',
  },
  'auth/rejected-credential': {
    kind: 'credentials',
    message: "We couldn't verify this sign-in attempt. Please try again.",
  },

  // ---- Account state -----------------------------------------------------
  'auth/user-disabled': {
    kind: 'account',
    message: 'This account has been disabled. Please contact support.',
  },
  'auth/email-already-in-use': {
    kind: 'account',
    message: 'This email is already registered. Please log in instead.',
  },
  'auth/credential-already-in-use': {
    kind: 'account',
    message:
      'An account already exists for this email. Please sign in with the method you used before.',
  },
  'auth/account-exists-with-different-credential': {
    kind: 'account',
    message:
      'An account already exists for this email. Please sign in with the method you used before.',
  },
  'auth/weak-password': {
    kind: 'account',
    message: 'Your password must be at least 6 characters long.',
  },
  'auth/password-does-not-meet-requirements': {
    kind: 'account',
    message: 'Please choose a stronger password.',
  },
  // Firebase reports a password policy violation on the reset screen under a
  // different code than the one above.
  'auth/password-does-not-meet-requirements-in-app': {
    kind: 'credentials',
    message: 'Please choose a stronger password.',
  },
  'auth/unverified-email': {
    kind: 'account',
    message: 'Please verify your email address before continuing.',
  },
  'auth/requires-recent-login': {
    kind: 'account',
    message: 'Please sign in again before performing this action.',
  },
  'auth/user-mismatch': {
    kind: 'account',
    message: 'This account was signed in differently. Please sign in again, then retry.',
  },
  'auth/user-token-expired': {
    kind: 'account',
    message: 'Your session has expired. Please sign in again.',
  },

  // ---- Rate limiting -----------------------------------------------------
  'auth/too-many-requests': {
    kind: 'rate-limit',
    message: 'Too many attempts. Please wait a moment and try again.',
  },
  'auth/quota-exceeded': {
    kind: 'rate-limit',
    message: 'Too many attempts right now. Please try again shortly.',
    hint: ({ projectId }) =>
      `Firebase Auth reported a usage quota for project ${projectId || '(unknown project)'}. Check Authentication → Usage / the Identity Toolkit quota, then retry.`,
  },

  // ---- Transport ---------------------------------------------------------
  'auth/network-request-failed': {
    kind: 'network',
    message: NETWORK_AUTH_MESSAGE,
  },
  'auth/timeout': {
    kind: 'network',
    message: 'The sign-in request timed out. Please check your connection and try again.',
  },

  // ---- Project configuration (retrying will never help) ------------------
  'auth/operation-not-allowed': {
    kind: 'configuration',
    message:
      'Email and password sign-in is currently turned off for Seedwel Hub. Please contact support.',
    hint: ({ projectId }) =>
      `Enable Email/Password under Firebase Console → Authentication → Sign-in method for project ${projectId || '(unknown project)'}.`,
  },
  'auth/configuration-not-found': {
    kind: 'configuration',
    message:
      'Sign-in is not set up correctly for Seedwel Hub. Please contact support.',
    hint: ({ projectId }) =>
      `Check that Authentication is initialised for project ${projectId || '(unknown project)'}, that Email/Password is enabled, and that the Identity Toolkit API is enabled in Google Cloud.`,
  },
  'auth/unauthorized-domain': {
    kind: 'configuration',
    message:
      "Sign-in isn't available from this web address yet. Please open the main Seedwel Hub site and try again, or contact support.",
    hint: ({ hostname, projectId }) =>
      `Add "${hostname || '(unknown host)'}" to Firebase Console → Authentication → Settings → Authorized domains for project ${projectId || '(unknown project)'}.`,
  },
  'auth/app-not-authorized': {
    kind: 'configuration',
    message:
      "This web address isn't authorised to use Seedwel Hub sign-in. Please contact support.",
    hint: ({ origin, projectId }) =>
      `Check the Google Cloud API key's HTTP-referrer restrictions include "${origin || '(unknown origin)'}" (project ${projectId || '(unknown project)'}).`,
  },
  'auth/invalid-api-key': {
    kind: 'configuration',
    message:
      "Sign-in isn't configured correctly for Seedwel Hub. Please contact support.",
    hint: ({ projectId }) =>
      `Check VITE_FIREBASE_API_KEY and its Google Cloud API-key restrictions (HTTP referrers must include the site origin) for project ${projectId || '(unknown project)'}.`,
  },
  'auth/internal-error': {
    kind: 'configuration',
    message:
      'The sign-in service had a temporary problem. Please try again in a moment.',
    hint: ({ projectId }) =>
      `Firebase returned an internal error for project ${projectId || '(unknown project)'}. Check the project's Auth configuration and Firebase status.`,
  },

  // ---- Email action links (verification / password reset) ----------------
  'auth/unauthorized-continue-uri': {
    kind: 'configuration',
    message:
      "That email link can't be used from this address. Please open it from the main Seedwel Hub site, or request a new one.",
    hint: ({ origin, projectId }) =>
      `Add "${origin || '(unknown origin)'}" to Firebase Console → Authentication → Settings → Authorized domains for project ${projectId || '(unknown project)'}.`,
  },
  'auth/invalid-continue-uri': {
    kind: 'configuration',
    message: 'That email link is not valid. Please request a new one.',
    hint: () =>
      'The continue URL passed to the Auth action must be on an Authorized domain.',
  },
  'auth/missing-continue-uri': {
    kind: 'configuration',
    message: 'That email link is not valid. Please request a new one.',
  },
  'auth/expired-action-code': {
    kind: 'action-code',
    message: 'This link has expired. Please request a new one.',
    hint: () =>
      'The one-time code in the email is older than Firebase allows (default: one hour). Nothing to fix in the console — the reset screen offers a fresh link.',
  },
  'auth/invalid-action-code': {
    kind: 'action-code',
    message: 'This link has already been used or is invalid. Please request a new one.',
    hint: () =>
      'The one-time code was already redeemed, was replaced by a newer reset email, or was altered in transit. The reset screen offers a fresh link.',
  },
  // Raised by this app (not by Firebase) when a reset link was opened without
  // its one-time code, e.g. because a mail client cut the address short.
  'auth/missing-action-code': {
    kind: 'action-code',
    message: 'This link is incomplete. Please request a new one.',
    hint: () =>
      'The reset URL reached the app without its oobCode parameter. Check that the email template did not wrap or shorten the link.',
  },

  'auth/invalid-message-payload': {
    kind: 'configuration',
    message: 'The email could not be sent. Please contact support.',
    hint: () =>
      'Fix invalid characters in Firebase Console → Authentication → Templates.',
  },
  'auth/invalid-sender': {
    kind: 'configuration',
    message: 'The email could not be sent. Please contact support.',
    hint: () =>
      'Fix the sender name/address in Firebase Console → Authentication → Templates.',
  },
  'auth/missing-android-pkg-name': {
    kind: 'configuration',
    message: 'The email could not be sent. Please contact support.',
    hint: () =>
      'An Android package name was supplied for the action link but no install URL was given. Send the request without actionCodeSettings, or supply both.',
  },
  'auth/missing-continue-uri-in-settings': {
    kind: 'configuration',
    message: 'The email could not be sent. Please contact support.',
  },

  // ---- Browser / WebView environment ------------------------------------
  'auth/web-storage-unsupported': {
    kind: 'environment',
    message:
      'Your browser is blocking the storage Seedwel Hub needs to keep you signed in. Turn off private browsing (or allow site data) and try again.',
    hint: () =>
      'localStorage/IndexedDB is unavailable — private mode, blocked cookies, or a WebView with DOM storage disabled.',
  },
  'auth/operation-not-supported-in-this-environment': {
    kind: 'environment',
    message:
      "Sign-in isn't supported in this browser. Please open Seedwel Hub in Chrome, Safari or Edge.",
    hint: () =>
      'The page must be served over http(s) with web storage enabled (not a file:// origin).',
  },
  'auth/invalid-persistence-type': {
    kind: 'environment',
    message: 'Sign-in could not be started in this browser. Please try again.',
  },
  'auth/unsupported-persistence-type': {
    kind: 'environment',
    message: 'Sign-in could not be started in this browser. Please try again.',
  },

  // ---- Popup / redirect --------------------------------------------------
  'auth/popup-closed-by-user': {
    kind: 'cancelled',
    message: 'The sign-in window was closed. Please try again.',
  },
  'auth/cancelled-popup-request': {
    kind: 'cancelled',
    message: 'The sign-in window was replaced by a newer attempt. Please try again.',
  },
  'auth/popup-blocked': {
    kind: 'environment',
    message: 'Your browser blocked the sign-in window. Please allow pop-ups and try again.',
  },
  'auth/captcha-check-failed': {
    kind: 'environment',
    message: 'Verification failed. Please refresh the page and try again.',
  },

  // ---- Password reset ----------------------------------------------------
  // Raised by this app (not by Firebase) when the signed-in account has no
  // password credential, so a reset email could never arrive.
  'auth/no-password-credential': {
    kind: 'account',
    message:
      'This account signs in with a linked provider, so there is no password to reset. Sign in with that provider instead.',
    hint: () =>
      'The account has no password credential, so no reset email was requested. Firebase would have answered "sent" and delivered nothing.',
  },
  // Password-policy failures when a new password is chosen from a reset link
  // are listed under "Account state" above.
};

// Codes the backend occasionally returns in a long form, e.g.
// "auth/api-key-not-valid.-please-pass-a-valid-api-key.".
const CODE_PREFIXES = [
  ['auth/api-key-not-valid', 'auth/invalid-api-key'],
  ['auth/invalid-api-key', 'auth/invalid-api-key'],
];

// The SDK converts any backend error it does not recognise into a kebab-cased
// code (API_KEY_HTTP_REFERRER_BLOCKED -> auth/api-key-http-referrer-blocked), so
// whole families of configuration failures arrive under codes we cannot list
// one by one. Classify those by shape so they never fall back to the dead end.
const FALLBACK_RULES = [
  [/^auth\/api-key/, 'auth/invalid-api-key'],
  [/blocked|referrer|referer/, 'auth/app-not-authorized'],
  [/configuration|not-enabled|project-not-found/, 'auth/configuration-not-found'],
];

/** Plain `code -> message` table (kept for callers that only want the copy). */
export const AUTH_ERROR_MESSAGES = Object.freeze(
  Object.fromEntries(
    Object.entries(ENTRIES).map(([code, entry]) => [code, entry.message])
  )
);

/** Every code this app knows how to explain. */
export const KNOWN_AUTH_ERROR_CODES = Object.freeze(Object.keys(ENTRIES));

function normalizeCode(code) {
  if (typeof code !== 'string' || !code) return '';
  if (ENTRIES[code]) return code;
  const prefixed = CODE_PREFIXES.find(([prefix]) => code.startsWith(prefix));
  return prefixed ? prefixed[1] : code;
}

function isNetworkLike(error) {
  const text = `${error?.code || ''} ${error?.message || ''}`;
  return /network|offline|unreachable|connection|timed? ?out|failed to fetch/i.test(text);
}

/**
 * Describe an auth failure without ever exposing a raw Firebase code to the
 * user.
 *
 * @param {unknown} error  The error thrown by a Firebase Auth call.
 * @param {{ projectId?: string, hostname?: string, origin?: string }} [context]
 *        Diagnostics context used only to build the developer hint.
 * @returns {{ code: string|null, kind: string, message: string, hint: string }}
 */
export function describeAuthError(error, context = {}) {
  const rawCode = typeof error?.code === 'string' ? error.code : '';
  const code = normalizeCode(rawCode);
  let entry = ENTRIES[code];
  if (!entry && rawCode) {
    const rule = FALLBACK_RULES.find(([pattern]) => pattern.test(rawCode));
    if (rule) entry = ENTRIES[rule[1]];
  }

  let kind = entry?.kind;
  if (!kind) kind = isNetworkLike(error) ? 'network' : 'unknown';

  const message =
    entry?.message ||
    (kind === 'network' ? NETWORK_AUTH_MESSAGE : rawCode ? UNKNOWN_AUTH_MESSAGE : GENERIC_AUTH_MESSAGE);

  let hint = entry?.hint ? entry.hint(context) : '';
  if (!hint) {
    // An unmapped code is still explained in plain words on screen, and the
    // developer gets the exact code and where to look. That way a brand-new
    // Firebase error is diagnosable instead of ending at "Something went wrong."
    hint = rawCode
      ? `Unmapped Firebase Auth error "${rawCode}". Check the Auth configuration for project ${context.projectId || '(unknown project)'}.`
      : error?.notAnError
        ? `The failure carried no error at all (${error.notAnErrorValue === 'undefined' ? 'nothing was thrown' : `a value of type ${error.notAnErrorValue}`}). Check the Auth configuration for project ${context.projectId || '(unknown project)'}.`
        : `No Firebase error code was provided (${error?.message || 'unknown error'}). Check the Auth configuration for project ${context.projectId || '(unknown project)'}.`;
  }

  return { code: rawCode || null, kind, message, hint };
}

/** Convenience wrapper used by the auth screens. */
export function friendlyAuthError(error, context) {
  return describeAuthError(error, context).message;
}
