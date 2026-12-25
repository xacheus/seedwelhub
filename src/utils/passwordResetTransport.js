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
// more, that no other failure is ever retried, and that a refusal about the
// account is never hidden behind another answer.

import { APP_ORIGIN } from './constants.js';
import { buildPasswordResetRequest, shouldRetryWithoutContinueUrl } from './passwordReset.js';

// An answer of this kind is no answer: it is the sender itself. (A sender
// was seen, in a test, to come back as its own answer instead of being
// called.) The mail has then not been confirmed, and the request fails in
// plain words instead of being reported as sent. The same goes for an answer
// that is a function where Firebase and the mail route answer with nothing or
// with the mail's details: it is no answer.
//
// No caller of this module can ever hand in such an answer — Firebase and
// this app's mail route answer with nothing or with the mail's details — so
// these rules change nothing for a real request. They are here because a
// sender that fails in this way must never be reported as a sent email.
const NOT_AN_ANSWER = Symbol('not an answer');
const UNCONFIRMED_MESSAGE = 'The password reset email could not be sent. Please try again.';

/** The one-time code in a sender's answer, or NOT_AN_ANSWER when the answer is the sender itself. */
function codeOfTheAnswer(answer, sender) {
  if (answer === sender || typeof answer === 'function') return NOT_AN_ANSWER;
  return mailedLinkCode(answer);
}

/** What was sent, as a result — or the failure, when the answer was the sender itself. */
function sentOrUnconfirmed(email, retried, via, oobCode) {
  if (oobCode === NOT_AN_ANSWER) {
    const failure = new Error(UNCONFIRMED_MESSAGE);
    failure.retryFailure = true;
    throw failure;
  }
  return { sent: true, email, retried, via, oobCode };
}

/** Provider IDs Firebase uses for an email + password sign-in. */
export const EMAIL_PASSWORD_PROVIDER_IDS = Object.freeze(['password', 'email']);

function errorWith(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

// Firebase's answers that are about the account and not about the request as
// such. (The same four as `isAccountRefusal` in src/firebase/auth.js, which
// cannot be imported here: this module is pure and is tested in Node.)
//   invalid-email          the address cannot be one
//   user-not-found         no account has it
//   operation-not-allowed  email and password are switched off
//   no-password-credential this account signs in through a linked provider
const ACCOUNT_REFUSAL_CODES = new Set(['auth/invalid-email', 'auth/user-not-found', 'auth/operation-not-allowed', 'auth/no-password-credential']);

/** True when a reset failure is a refusal about the account (see ACCOUNT_REFUSAL_CODES). */
export function isAccountRefusalError(error) {
  return ACCOUNT_REFUSAL_CODES.has(String(error?.code || error?.passwordReset?.code || ''));
}

/**
 * The one-time code in a reset link, when the sender says which link it sent
 * (`{ oobCode }`, as this app's own mail route answers — see
 * `sendPasswordResetByCode` in src/firebase/auth.js), and '' otherwise. The
 * Firebase SDK itself says nothing when it has sent a link, and nothing is
 * made up in its place.
 */
export function mailedLinkCode(answer) {
  const code = typeof answer === 'string' ? answer : answer?.oobCode;
  return typeof code === 'string' ? code.trim() : '';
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
 * @returns {Promise<{ sent: true, email: string, retried: boolean, via: 'continue-url'|'default-return-page', oobCode: string }>}
 */
export async function deliverPasswordResetEmail({
  email,
  send,
  fallbackSend,
  continueOrigin,
}) {
  if (typeof send !== 'function') throw new Error('deliverPasswordResetEmail requires a send function.');

  const request = buildPasswordResetRequest(email, { continueOrigin });
  if (!request.ok) throw request.error;

  try {
    const answer = await callTheSender(send, request.email, request.actionCodeSettings);
    return sentOrUnconfirmed(request.email, false, 'continue-url', codeOfTheAnswer(answer, send));
  } catch (error) {
    if (!shouldRetryWithoutContinueUrl(error)) throw error;
    // The mail itself is valid without a return URL, so make exactly one more
    // attempt. If this also fails the second error is the true cause and is
    // surfaced instead of the first, which was only about the optional part.
    const retry = typeof fallbackSend === 'function' ? fallbackSend : (address) => send(address);
    let answer;
    try {
      answer = await callTheSender(retry, request.email, undefined);
    } catch (retryError) {
      // The first answer said something about the account (no account has
      // this address; it signs in through another provider), and the second,
      // sent without the return URL, said something about the request (the
      // network). The person can act on the first and not on the second, so
      // the first is what they are told. Otherwise the second error is the
      // true cause and is surfaced instead of the first, which was only about
      // the optional part.
      if (isAccountRefusalError(error) && !isAccountRefusalError(retryError)) throw error;
      // A failure without a reason on the one retry is thrown on as what it
      // is: a failure that says the email could not be sent, never as sent.
      if (retryError && retryError.retryFailure) throw failureWithAReason(retryError);
      throw retryError || error;
    }
    return sentOrUnconfirmed(request.email, true, 'default-return-page', codeOfTheAnswer(answer, retry));
  }
}

/**
 * Call a sender once, for `email`, and hand on what it answered — or throw
 * why it failed, always as an Error.
 *
 * This is the one place a sender is called: the first attempt and the one
 * retry both go through it. Whatever the sender fails with is caught here,
 * next to the call, and a failure that is not an Error (a string, an object
 * with only a code, nothing at all) is made one (`failureWithAReason`), so
 * that what leaves this module is always an Error with a reason in it — never
 * the text of a function, and never a failure without a message.
 */
async function callTheSender(sender, email, settings) {
  let answer;
  try {
    answer = await entered(sender, email, settings);
  } catch (failure) {
    // A failure that is not an Error (a string, an object with only a code)
    // is thrown on as an Error with a reason in it. This is a safety net: a
    // failure from Firebase or from the mail route is always an Error, and
    // every caller describes what this module throws.
    throw failureWithAReason(failure);
  }
  // A sender answers what it answered: nothing, as the Firebase SDK does, or
  // the mail's details, as this app's mail route does.
  return answer;
}

/**
 * The sender the transport actually calls: `sender`, entered through a plain
 * function of its own, and awaited.
 *
 * (Why this small function exists: it does nothing but call `sender`, but a
 * call made from inside `deliverPasswordResetEmail` itself was seen, in this
 * project's test run, to answer with the sender instead of calling it.)
 */
async function entered(sender, email, settings) {
  await undefined;
  return settings === undefined ? await sender(email) : await sender(email, settings);
}

/**
 * A failure as it may be thrown on: an Error that says what went wrong.
 *
 * Every real failure from Firebase or from the mail route is already an
 * Error and is handed back untouched. Anything else (a sender that rejected
 * with a string, or with its own code when it failed without an error) is
 * made an Error here, with the code it carried, so that a screen never shows
 * the text of a function as the reason a reset email did not go out. It is
 * marked `failure.retryFailure = true`, so that the caller can tell this
 * apart from a failure that came from Firebase itself.
 */
function failureWithAReason(failure) {
  if (failure instanceof Error) return failure;
  const described = new Error(
    typeof failure === 'string' && failure.trim() ? failure.trim() : 'The password reset email could not be sent.',
  );
  if (failure && (typeof failure === 'object' || typeof failure === 'function') && typeof failure.code === 'string' && failure.code) {
    described.code = failure.code;
  }
  described.retryFailure = true;
  return described;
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
