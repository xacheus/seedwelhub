// Device-independent transport for password-reset emails.
//
// This module owns the one rule that makes a reset request behave identically
// on every device: the bytes handed to Firebase Auth are a pure function of
// the email address. Nothing here reads `window`, `localStorage`, the user
// agent, the clock's time zone or the build's host, so a phone, a laptop, the
// Android WebView and an embedded preview all issue the same request.
//
// It is dependency-injected (`send`, `fallbackSend`) and therefore fully
// unit-testable in Node: `scripts/verify-password-reset.mjs` proves, among
// other things, that a refused continuation URL costs one retry and nothing
// more, and that no other failure is ever retried.

import { APP_ORIGIN } from './constants.js';
import { buildPasswordResetRequest, shouldRetryWithoutContinueUrl } from './passwordReset.js';

/** Provider IDs Firebase uses for an email + password sign-in. */
export const EMAIL_PASSWORD_PROVIDER_IDS = Object.freeze(['password', 'email']);

function errorWith(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Ask Firebase Auth to email a password-reset link.
 *
 * Attempt 1 carries the canonical, authorised continuation URL so the user
 * returns to the branded login screen with its confirmation message. If
 * Firebase refuses that optional part of the request (the host is not an
 * authorised domain, the URL is not accepted), attempt 2 sends the very same
 * request without it. Firebase then returns the user to its own hosted page —
 * less polished, but the email is sent, which is the point.
 *
 * @param {object} input
 * @param {string} input.email
 * @param {Function} input.send          (email, settings) => Promise
 * @param {Function} [input.fallbackSend] (email) => Promise — used for the
 *        single retry. Defaults to `send` called with no settings.
 * @param {string} [input.continueOrigin] an authorised origin; defaults to the
 *        canonical production origin, never the current host.
 * @returns {Promise<{ sent: true, email: string, retried: boolean, via: 'continue-url'|'default-return-page' }>}
 */
export async function deliverPasswordResetEmail({
  email,
  send,
  fallbackSend,
  continueOrigin = APP_ORIGIN,
}) {
  if (typeof send !== 'function') throw new Error('deliverPasswordResetEmail requires a send function.');

  const request = buildPasswordResetRequest(email, { continueOrigin });
  if (!request.ok) throw request.error;

  try {
    await send(request.email, request.actionCodeSettings);
    return { sent: true, email: request.email, retried: false, via: 'continue-url' };
  } catch (error) {
    if (!shouldRetryWithoutContinueUrl(error)) throw error;
    // The mail itself is valid without a return URL, so make exactly one more
    // attempt. If this also fails the second error is the true cause and is
    // surfaced instead of the first, which was only about the optional part.
    // `async`, so a sender that throws synchronously is reported as a
    // rejection exactly like one that returns a rejected promise.
    const retry = typeof fallbackSend === 'function' ? fallbackSend : async () => send(request.email, undefined);
    try {
      await retry(request.email);
    } catch (retryError) {
      throw retryError || error;
    }
    return { sent: true, email: request.email, retried: true, via: 'default-return-page' };
  }
}

/**
 * Sign-in providers on the account, read from the Firebase user. Needed because
 * an account created with Google (or any other federated provider) has no
 * password for Firebase to reset, and Firebase's own answer for that case is
 * deliberately indistinguishable from success.
 */
export function providerIdsOf(user) {
  const list = Array.isArray(user?.providerData) ? user.providerData : [];
  const ids = list.map((entry) => entry?.providerId).filter(Boolean);
  if (user?.email && !ids.length) ids.push('password');
  return [...new Set(ids)];
}

const PROVIDER_LABELS = Object.freeze({
  'google.com': 'Google',
  'apple.com': 'Apple',
  'facebook.com': 'Facebook',
  'github.com': 'GitHub',
  'twitter.com': 'X',
  'microsoft.com': 'Microsoft',
  'yahoo.com': 'Yahoo',
  'phone': 'your phone number',
});

/** Human name of the provider an account signs in with, or '' if it is email + password. */
export function federatedProviderLabel(user) {
  const ids = providerIdsOf(user);
  if (ids.some((id) => EMAIL_PASSWORD_PROVIDER_IDS.includes(id))) return '';
  const other = ids.find((id) => !EMAIL_PASSWORD_PROVIDER_IDS.includes(id));
  if (!other) return '';
  return PROVIDER_LABELS[other] || 'the service you signed up with';
}

export const NO_PASSWORD_MESSAGE =
  'This account signs in with a linked provider, so there is no password to reset.';

/** The error thrown instead of sending a mail that would never arrive. */
export function noPasswordError(label) {
  const error = errorWith('auth/no-password-credential', NO_PASSWORD_MESSAGE);
  error.providerLabel = label || '';
  return error;
}
