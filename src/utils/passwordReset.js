// Password-reset rules shared by every screen that sends a reset email.
//
// Pure and free of Firebase/DOM imports so `scripts/verify-password-reset.mjs`
// can exercise every branch in Node without a project or a network.
//
// Why this module exists
// ----------------------
// "Send Password Reset Email" (Settings → Password, and the forgot-password
// screen) used to hand Firebase Auth a continuation URL built from
// `window.location.origin`. Firebase validates that URL against
// Authentication → Settings → Authorized domains BEFORE it sends anything, so
// on any host that is not listed there (a Vercel preview, a custom domain, a
// tunnel, the Android WebView's https://localhost) the request was rejected
// with `auth/unauthorized-continue-uri` and the user only ever saw "Could not
// send reset email." — a sentence with no cause and no next step. The same
// hardcoded line was shown for every other failure, on every device.
//
// The rules below replace that:
//
//   * A reset request is a pure function of the email address. It never
//     carries a continuation URL that depends on the current host: the mail
//     returns to the canonical, authorised app URL, and if Firebase refuses
//     even that optional part the same request is sent once more without it.
//   * Nothing in the request depends on the local device: no window, no
//     storage, no time zone, no browser sniffing. The Firebase Auth call
//     receives the same input on a phone, a laptop, the Android WebView and an
//     embedded preview, so an outcome cannot depend on the device.
//   * Every failure is classified into plain-language copy that says what
//     happened and what to do next; the raw code is kept for diagnostics.
//   * A link that Firebase sends back to the app is always taken to the one
//     screen that redeems its code, whatever path it arrived on.
//   * The six-digit code of the forgot-password form shares the rest of the
//     flow: the same way into the app for a link (`RESET_CODE_LINK_MODE`), the
//     same sentence once the password is saved, announced once and never by
//     anything in an address (`announcePasswordResetByCode`).

import { APP_ORIGIN } from './constants.js';
import { describeAuthError, NETWORK_GENERIC_MESSAGE, RESET_UNAVAILABLE_MESSAGE } from './authErrors.js';

// The sentence the log-in screen shows once a reset has been finished.
export const PASSWORD_RESET_DONE_MESSAGE = 'Your password has been reset. Sign in with your new password.';

/**
 * Where a finished reset is announced: the log-in screen. The address carries
 * nothing. It used to be '/login?passwordReset=complete', and the banner was
 * shown whenever that parameter was there — which meant that any link to
 * /login?passwordReset=complete could put "Your password has been reset." in
 * front of someone who had reset nothing. Whether a reset was finished is now
 * known to the page that finished it (announcePasswordResetDone) and to
 * nothing in an address bar: see takeFinishedResetMessage.
 */
export const PASSWORD_RESET_ROUTE = '/login';
/** In-app screen that consumes the one-time code inside a reset email. */
export const RESET_PASSWORD_PAGE = '/reset-password';
/** The query parameter of the old address of a finished reset (see PASSWORD_RESET_ROUTE). */
export const RESET_COMPLETE_PARAM = 'passwordReset';
export const RESET_COMPLETE_VALUE = 'complete';
// Firebase names its modes in camelCase (`resetPassword`), but a mail client,
// a proxy or a keyboard that changes the case of the address must not turn a
// valid link into a dead one. Modes are therefore compared in lower case and
// written back in Firebase's own spelling: one canonical address for one link.
const RESET_MODE = 'resetpassword';
const VERIFY_EMAIL_MODE = 'verifyemail';

/**
 * The value of `mode` in the link of a reset mail that carries a six-digit
 * code instead of a one-time code for the reset screen (the code flow, see
 * `sendLinkWhenCodeCouldNotBeSent` in src/firebase/auth.js). Such a link
 * brings the person to the reset screen, which tells them where their code is
 * used. Nothing in it can make the screen send an email.
 */
export const RESET_CODE_LINK_MODE = 'resetCode';

/** The query values Firebase appends when it sends a visitor back to us. */
export const RESET_ACTION_PARAMS = Object.freeze({ mode: 'resetPassword', code: 'oobCode' });
/** The same for a verification link: its own mode, and the same code parameter. */
export const VERIFY_EMAIL_ACTION_PARAMS = Object.freeze({ mode: 'verifyEmail', code: RESET_ACTION_PARAMS.code });

/** In-app screen for a verification link: the branded six-digit code screen. */
export const VERIFY_EMAIL_PAGE = '/verify-email';

// The query parameters of an address as plain name/value pairs.
//
// Deliberately NOT the platform's `URLSearchParams`: a browser and Node
// accept a leading "?" and answer `get('mode')`, but another implementation of
// the same interface (a WebView polyfill, a test document's window) may keep
// the "?" as part of the first name and then answer null for every parameter.
// That turned every link from an email into a dead one wherever it happened.
// Reading the string here means a link is read the same on every device.
function queryEntries(search) {
  const text = String(search == null ? '' : search).trim();
  const entries = [];
  if (!text) return entries;
  const parts = text.split('&');
  for (let index = 0; index < parts.length; index += 1) {
    const part = index === 0 ? parts[0].replace(/^[?#]+/, '') : parts[index];
    if (!part) continue;
    const split = part.indexOf('=');
    const rawName = split === -1 ? part : part.slice(0, split);
    const rawValue = split === -1 ? '' : part.slice(split + 1);
    let name = rawName;
    let value = rawValue;
    try {
      name = decodeURIComponent(rawName.replace(/\+/g, ' '));
      value = decodeURIComponent(rawValue.replace(/\+/g, ' '));
    } catch {
      // A malformed escape sequence is kept exactly as it was typed.
    }
    entries.push([name, value]);
  }
  return entries;
}

/** The first value of a query parameter in a query string, or '' when there is none. */
export function queryValue(search, name) {
  const entries = queryEntries(search);
  for (let index = 0; index < entries.length; index += 1) {
    if (entries[index][0] === name) return entries[index][1];
  }
  return '';
}

/** A query string built from name/value pairs, in their order, escaped. */
function queryString(pairs) {
  const parts = [];
  for (let index = 0; index < pairs.length; index += 1) {
    parts.push(encodeURIComponent(pairs[index][0]) + '=' + encodeURIComponent(pairs[index][1]));
  }
  return parts.join('&');
}

/** The first parameter called `name` in a string, trimmed and in lower case. */
function lowerValue(search, name) {
  return queryValue(search, name).trim().toLowerCase();
}

/**
 * True when an address is in the old shape of "the password has just been
 * reset" (see PASSWORD_RESET_ROUTE). It says nothing about whether a reset
 * happened — anyone can write it into a link — so it never makes the banner
 * appear (see takeFinishedResetMessage). The log-in screen and the router
 * still recognise it for two things: a link that carries it is cleaned off
 * the address, and a device that is still signed in is not sent away before
 * a banner that was announced in this page has been seen.
 */
export function isPasswordResetCompletion(search) {
  try {
    return queryValue(search, RESET_COMPLETE_PARAM) === RESET_COMPLETE_VALUE;
  } catch {
    return false;
  }
}

/** The same address without the old "password has been reset" parameter; '' when there is nothing to remove. */
export function withoutResetCompletion(search) {
  if (!isPasswordResetCompletion(search)) return '';
  const rest = String(search || '')
    .replace(/^\?/, '')
    .split('&')
    .filter((pair) => pair.split('=')[0] !== RESET_COMPLETE_PARAM)
    .join('&');
  return rest ? `?${rest}` : '';
}

// --- The confirmation of a finished reset ---------------------------------
//
// Kept in this module's memory and nowhere else: not in an address, not in the
// storage of the browser. Only the reset screen writes it, right after Firebase
// has accepted the new password, and the log-in screen shows it once and
// forgets it. So "Your password has been reset." can only ever be the answer to
// a password that was saved in this very page — never the doing of a link
// someone was sent.

let finishedReset = null;
// The page in which the announcement was made. A page is made once each time
// the app is loaded, so an announcement never outlives the page that made it.
const announcedInPage = typeof window === 'undefined' ? null : window;

/**
 * Say that a new password has just been saved in this page, and what the
 * log-in screen should tell the person: the usual sentence, or — when this
 * device stays signed in to a different account, whose password has not
 * changed — the sentence that says so. `now` is the time of the announcement.
 */
export function announcePasswordResetDone({ keptOtherSession = false } = {}, now = Date.now()) {
  finishedReset = {
    sentence: keptOtherSession ? RESET_KEPT_OTHER_SESSION_MESSAGE : PASSWORD_RESET_DONE_MESSAGE,
    at: Number(now) || 0,
  };
  finishedCodeReset = false;
  return finishedReset.sentence;
}

/** How long the log-in screen will show a confirmation after the reset, in milliseconds: a minute. */
export const RESET_DONE_NOTICE_MS = 60000;

// How the page was come by when the password was saved, once anything in
// this page has looked for a confirmation (see noteHowPageWasOpened).
let cameByReload = null;

/**
 * True when the page asking has just been loaded or reloaded, and false when
 * the app brought the screen asking here itself — in the same page, a moment
 * after something happened. A reset that was announced in an earlier page
 * load is not this page's to confirm. Nothing in an address says so: the
 * browser itself is asked how this page was come by. When there is no browser
 * to ask, the answer is no: there is nothing to say about a page that is not
 * there.
 *
 * The browser says how the *page* was come by, which is the same answer every
 * time within one page. It is asked once, when the confirmation is looked for
 * (see noteHowPageWasOpened).
 */
export function openedByReload() {
  try {
    const entries = typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function'
      ? performance.getEntriesByType('navigation')
      : [];
    const type = entries && entries[0] ? entries[0].type : '';
    return type === 'reload' || type === 'back_forward';
  } catch {
    return false;
  }
}

// The page in which a finished reset is announced is the page the password
// was saved in, and the log-in screen is reached from the reset screen a
// moment later. What decides whether the confirmation can be read is how the
// page was come by at that earlier moment — not how it is come by when the
// log-in screen is drawn. So it is noted when the confirmation is first
// looked for, and noted again only when the page asks about itself in as many
// words (`newPage`).
function noteHowPageWasOpened({ newPage = false } = {}) {
  if (newPage || cameByReload === null) cameByReload = newPage ? true : openedByReload();
  return cameByReload;
}

/**
 * The sentence of the reset that was just finished in this page, or '' when
 * there is none to show: nothing was announced, it was announced longer than
 * RESET_DONE_NOTICE_MS ago, it was announced at a time later than `now`, or
 * the page was come by by a load or a reload (`newPage`, or the browser's own
 * word — see openedByReload; the confirmation belongs to the page in which
 * the password was saved). Reading uses it up. A password that was saved with
 * a six-digit code in this page is announced the same way, and comes to the
 * same sentence.
 */
export function takeFinishedResetMessage({ now = Date.now(), newPage = false } = {}) {
  const pending = finishedReset;
  finishedReset = null;
  const reloaded = noteHowPageWasOpened({ newPage });
  const otherPage = announcedInOtherPage();
  if (!pending && codeResetIsWaitingToBeRead({ now, newPage })) {
    // The password was saved with a six-digit code: the same sentence.
    finishedCodeReset = false;
    return reloaded || otherPage ? '' : PASSWORD_RESET_DONE_MESSAGE;
  }
  if (!pending || reloaded || otherPage) return '';
  const age = Number(now) - pending.at;
  if (!(age >= 0) || age > RESET_DONE_NOTICE_MS) return '';
  return pending.sentence;
}

// Whether the page that asks is not the page in which the reset was announced.
function announcedInOtherPage() {
  return typeof window !== 'undefined' && announcedInPage !== null && window !== announcedInPage;
}

/**
 * True while a reset that was just finished in this page is still waiting to
 * be read (see takeFinishedResetMessage). Unlike reading, looking does not use
 * it up. The router's guard and the log-in screen both ask this one question,
 * so that a device which is still signed in — to a different account, whose
 * password has not changed — is not kept on the log-in screen by a
 * confirmation that the screen itself would not show. A page that was come by
 * by a load or a reload says nothing about a reset. Nothing in an address can
 * make this true.
 */
export function hasFinishedReset({ now = Date.now(), newPage = false } = {}) {
  if (noteHowPageWasOpened({ newPage })) return false;
  if (!finishedReset || announcedInOtherPage()) return false;
  const age = Number(now) - finishedReset.at;
  return age >= 0 && age <= RESET_DONE_NOTICE_MS;
}

/**
 * Where a device that is signed in is sent away from a screen that is only
 * for visitors who are signed out (log in, register, forgot password), or ''
 * when it is left where it is. This is the whole of that rule, so that the
 * router and the log-in screen follow the same one:
 *
 *   * Nobody is signed in yet (the session is still being looked for, or
 *     there is none): stay. The session still being looked for (null) counts
 *     as not signed in: the guard in front of these screens waits for it, and
 *     a screen that did not would let a visitor who is signed in see the form
 *     for a moment before being sent home.
 *   * A reset was just finished in this page and its confirmation has not
 *     been shown yet — on this very device, which stays signed in to a
 *     different account: stay, so that the person can read it.
 *   * Otherwise: home. An address in the old shape of the confirmation does
 *     not keep anyone on the log-in screen — a link must not decide that.
 *     The old word is cleaned off the address first (withoutResetCompletion),
 *     and only then is the device sent home.
 *
 * @param {boolean|null} signedIn whether this device holds a session; null
 *        while that is not known yet
 */
export function publicScreenRedirect(signedIn) {
  if (signedIn !== true) return '';
  return hasFinishedReset() ? '' : '/';
}

/**
 * The sentence of a reset that was finished with a six-digit code in this
 * page (the forgot-password form, see `announcePasswordResetByCode`) is the
 * one above, and is announced the same way: once, in the page it happened
 * in, for a short while, and never in a page that was come by by a load or a
 * reload.
 */
let finishedCodeReset = false;
let codeResetAnnouncedAt = 0;

/**
 * Note that a new password was just saved on this device with a six-digit
 * code. The log-in screen says so once, in the same words as after a link
 * reset (PASSWORD_RESET_DONE_MESSAGE) — it cannot tell the two apart, and
 * does not need to.
 */
export function announcePasswordResetByCode(now = Date.now()) {
  finishedReset = null;
  finishedCodeReset = true;
  codeResetAnnouncedAt = Number(now) || 0;
  return PASSWORD_RESET_DONE_MESSAGE;
}

// Whether a code reset was announced in this page and has not been read yet.
function codeResetIsWaitingToBeRead({ now, newPage }) {
  if (!finishedCodeReset) return false;
  // An announcement is not kept for ever, and not for a page that has just
  // been loaded (see takeFinishedResetMessage).
  const reloaded = newPage || cameByReload === true;
  const age = Number(now) - codeResetAnnouncedAt;
  if (reloaded || announcedInOtherPage() || !(age >= 0) || age > RESET_DONE_NOTICE_MS) {
    finishedCodeReset = false;
    return false;
  }
  return true;
}

/** Forget an announced confirmation. */
export function forgetFinishedReset() {
  finishedReset = null;
  finishedCodeReset = false;
  cameByReload = null;
}

/** True when a query string carries a Firebase password-reset code to redeem. */
export function hasPasswordResetCode(search) {
  try {
    const mode = lowerValue(search, 'mode');
    const code = queryValue(search, RESET_ACTION_PARAMS.code).trim();
    return mode === RESET_MODE && Boolean(code);
  } catch {
    return false;
  }
}

/**
 * The in-app route for a URL that carries a Firebase password-reset code, or
 * '' when the URL carries none (or already is the right screen). Pure string
 * work — used by the router, the native deep-link handler and the static-host
 * redirect, so every way into the app agrees on one destination.
 *
 * The other parameters of the query travel as they were, and the code is
 * trimmed of any space around it: one canonical address for one link, whether
 * it was typed, pasted or rewritten by a mail client.
 *
 * @param {string} [pathname] the path the visitor arrived on
 * @param {string} [search]   the query string of that address, with or
 *                            without its leading "?"
 */
export function resetPasswordRouteFor(pathname, search) {
  try {
    const mode = lowerValue(search, 'mode');
    const code = queryValue(search, RESET_ACTION_PARAMS.code).trim();
    if (mode !== RESET_MODE) return '';
    if (!code) return '';
    const path = (String(pathname ? pathname : '/')).replace(/\/+$/, '') || '/';
    if (path === RESET_PASSWORD_PAGE) return '';
    // The same address with the one-time code trimmed of any space around it.
    const pairs = queryEntries(search).map((pair) =>
      pair[0] === RESET_ACTION_PARAMS.code ? [pair[0], code] : pair,
    );
    return RESET_PASSWORD_PAGE + '?' + queryString(pairs);
  } catch {
    return '';
  }
}

/**
 * The page a Firebase-hosted action link should really open inside this app,
 * or '' when the URL is not an action link we handle — and so carries no code
 * to redeem. Used wherever a link can arrive on a path of the site: the
 * router, the native deep-link handler, the static-host page for unknown paths.
 *
 *   ?mode=resetPassword&oobCode=…  → the form that chooses a new password
 *   ?mode=verifyEmail&oobCode=…    → the branded six-digit verification screen
 *   ?mode=resetCode&oobCode=…      → the reset screen, which says that the
 *                                    six-digit code of the mail is typed on
 *                                    the forgot-password screen
 *
 * The one-time code travels with the route, trimmed, and nothing else in the
 * query does. The page that redeems a code needs it; a route without it would
 * open the screen with nothing to do. The link of a code mail carries a code
 * that the reset screen does not redeem; it is carried so that the link looks
 * like every other link in the address bar, and the screen looks at no more
 * than its mode.
 */
export function authActionRouteFor(search) {
  try {
    // Firebase sends its modes in camelCase; a mail client that upper-cases
    // the address must not turn a valid link into a dead one.
    const mode = lowerValue(search, 'mode');
    const code = queryValue(search, RESET_ACTION_PARAMS.code).trim();
    if (!code) return '';
    if (mode === RESET_MODE) {
      return RESET_PASSWORD_PAGE + '?' + queryString([['mode', RESET_ACTION_PARAMS.mode], [RESET_ACTION_PARAMS.code, code]]);
    }
    if (mode === VERIFY_EMAIL_MODE) {
      return VERIFY_EMAIL_PAGE + '?' + queryString([['mode', VERIFY_EMAIL_ACTION_PARAMS.mode], [VERIFY_EMAIL_ACTION_PARAMS.code, code]]);
    }
    if (mode === RESET_CODE_LINK_MODE.toLowerCase()) {
      // A link of a code mail whose code has already been refused (see
      // resetLinkScreenForRefusedCode): the refusal is named, and the screen
      // answers it on the device, in the words every refused link gets.
      const named = queryValue(search, RESET_REFUSAL_PARAM).trim().toLowerCase();
      if (Object.prototype.hasOwnProperty.call(REFUSAL_WORDS_IN_ADDRESS, named)) return resetPageWithRefusal(named);
      return RESET_PASSWORD_PAGE + '?' + queryString([['mode', RESET_CODE_LINK_MODE], [RESET_ACTION_PARAMS.code, code]]);
    }
    return '';
  } catch {
    return '';
  }
}

/** Absolute URL of an in-app path on a given origin (canonical by default). */
export function appUrl(path, origin) {
  if (typeof path !== 'string' || !path.trim()) return APP_ORIGIN + '/';
  const { origin: baseOrigin } = resolveAppOrigin(origin === undefined ? APP_ORIGIN : origin);
  // Only a string is accepted, and only when it is a single-slash absolute
  // path of this app ("/reset-password", "/login?passwordReset=complete").
  // Protocol-relative ("//host"), backslash and absolute URLs are refused, so
  // nothing here can ever point a link at another site.
  const raw = String(path ?? '').trim();
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return baseOrigin + '/';
  return baseOrigin + raw;
}

export const RESET_EMAIL_MAX_LENGTH = 254;
export const RESET_COOLDOWN_SECONDS = 60;

/**
 * The origin an in-app link may point at: the one supplied when it is a plain
 * HTTPS origin (or a local dev server), the canonical app origin otherwise.
 */
export function resolveAppOrigin(origin) {
  const canonical = new URL(APP_ORIGIN);
  let base;
  try {
    base = new URL(String(origin ?? '').trim() || APP_ORIGIN);
  } catch {
    base = canonical;
  }
  const isLocal =
    (base.hostname === 'localhost' || base.hostname === '127.0.0.1') &&
    (base.protocol === 'http:' || base.protocol === 'https:');
  if (base.protocol !== 'https:' && !isLocal) base = canonical;
  return { origin: base.origin, hostname: base.hostname, canonical: base.origin === canonical.origin };
}

/**
 * The "continue URL" a password-reset email returns to: the log-in screen with
 * its "your password has been reset" banner. Never derived from the host the
 * page happens to be served from.
 *
 * Only an HTTPS origin (or a plain local dev server) is ever accepted;
 * anything else — a custom scheme, plain http on a real host, a malformed
 * value — falls back to the canonical app URL. A reset link must never be
 * pointed at an origin the project has not authorised.
 */
export function passwordResetContinueUrl(origin) {
  return appUrl(PASSWORD_RESET_ROUTE, origin === undefined ? APP_ORIGIN : origin);
}

/** The "continue URL" used when Firebase asks where to host its own action handler. */
export function resetActionContinueUrl(origin) {
  return appUrl(RESET_PASSWORD_PAGE, origin === undefined ? APP_ORIGIN : origin);
}

/** Minimal, deliberately permissive shape check — Firebase stays the authority. */
export function isPlausibleEmail(value) {
  const email = String(value ?? '').trim();
  if (!email || email.length > RESET_EMAIL_MAX_LENGTH) return false;
  if (/\s/.test(email)) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

/**
 * The exact request handed to Firebase Auth for a password-reset email.
 *
 * @param {string} email  Address the user asked us to send to.
 * @param {{ continueOrigin?: string, includeContinueUrl?: boolean }} [options]
 *        `continueOrigin` must be a host the project has authorised. By
 *        default it is the canonical production origin, never the host the
 *        page happens to be served from.
 * @returns {{ ok: true, email: string, actionCodeSettings?: { url: string } }
 *         | { ok: false, code: 'auth/invalid-email', error: Error }}
 */
export function buildPasswordResetRequest(email, options = {}) {
  // The address is trimmed and lower-cased, so the same account is asked for
  // however it was typed. Nothing here looks at the device or the host.
  const normalized = String(email ?? '').trim().toLowerCase();
  if (!isPlausibleEmail(normalized)) {
    const error = new Error('A valid email address is required.');
    error.code = normalized ? 'auth/invalid-email' : 'auth/missing-email';
    return { ok: false, code: error.code, error };
  }
  if (options.includeContinueUrl === false) return { ok: true, email: normalized };
  return {
    ok: true,
    email: normalized,
    actionCodeSettings: { url: passwordResetContinueUrl(options.continueOrigin || APP_ORIGIN) },
  };
}

// Failures that mean "the optional part of the request was refused". The mail
// itself is valid without a return URL (Firebase then returns the user to its
// own hosted page), so exactly one second attempt is made without it. These
// are the ONLY conditions that trigger a retry: a wrong address, a disabled
// account, a rate limit or an unreachable network are never retried.
export const CONTINUE_URL_ERROR_CODES = Object.freeze([
  'auth/unauthorized-continue-uri',
  'auth/invalid-continue-uri',
  'auth/missing-continue-uri',
  'auth/argument-error',
]);

// The same refusal can also arrive without a code at all — as a bare Error
// whose message names the part of the request that was rejected.
const CONTINUE_URL_TEXT = /continue[ _-]?(uri|url)|continueurl|return ?url/;

/**
 * True when Firebase refused the optional continuation URL, not the request.
 *
 * A retry is only ever justified for this narrow family: the mail itself is
 * valid without a return URL (Firebase then shows its own page), so sending
 * the same request once more without that part is safe. Every other failure —
 * a wrong address, a rate limit, an unreachable network, a disabled provider —
 * is never retried, because a second request could only repeat it or, worse,
 * turn a "wait a minute" into a longer block.
 */
export function shouldRetryWithoutContinueUrl(error) {
  if (typeof error === 'string') return CONTINUE_URL_TEXT.test(error.toLowerCase());
  if (!error || typeof error !== 'object') return false;
  const code = typeof error.code === 'string' ? error.code.trim().toLowerCase() : '';
  if (CONTINUE_URL_ERROR_CODES.includes(code)) return true;
  // A *known* Firebase code is taken at its word: only the four codes above
  // mean "the return URL was refused". Guessing from the text of a rate-limit
  // or a network error would risk a pointless second request.
  if (code.startsWith('auth/')) return false;
  const text = `${code} ${typeof error.message === 'string' ? error.message : ''}`.toLowerCase();
  return CONTINUE_URL_TEXT.test(text);
}

// "We cannot confirm it was sent", as opposed to "it was not sent". Auth
// deliberately hides whether an address has an account; the copy must too.
const UNCONFIRMED_CODES = new Set([
  'auth/user-not-found',
  'auth/invalid-credential',
  'auth/invalid-login-credentials',
]);

// Plain-language copy for the reset flow specifically. Keys are the buckets
// from `authErrors.js`; `code` entries win when a code has its own wording.
// None of them is ever a dead end: each says what happened, and what to do.
export const RESET_ERROR_MESSAGES = Object.freeze({
  // The address itself.
  'auth/invalid-email': 'Please enter a valid email address and try again.',
  'auth/missing-email': 'Please enter the email address linked to your account.',
  // The account.
  'auth/no-password-credential':
    'This account signs in with a linked provider, so there is no Seedwel Hub password to reset.',
  'auth/user-disabled':
    'This account has been disabled, so a reset email cannot be sent. Please contact Seedwel support.',
  'auth/requires-recent-login': 'For your security, please sign in again, then request the reset email.',
  'auth/user-token-expired': 'For your security, please sign in again, then request the reset email.',
  'auth/user-mismatch': 'For your security, please sign in again, then request the reset email.',
  // The mail could not be sent.
  'auth/too-many-requests': 'A reset email was requested very recently. Please wait a minute, then try again.',
  'auth/quota-exceeded': 'We have reached today’s email limit for password resets. Please try again later or contact Seedwel support.',
  'auth/network-request-failed': NETWORK_GENERIC_MESSAGE,
  network: NETWORK_GENERIC_MESSAGE,
  // The link from the email (second half of the flow).
  'auth/invalid-action-code': 'This reset link has already been used or is not valid. Please request a new one.',
  'auth/expired-action-code': 'This reset link has expired. Please request a new one.',
  'auth/missing-action-code': 'This reset link is incomplete. Please request a new one.',
  // The new password chosen from the link.
  'auth/weak-password': 'Please choose a password with at least 6 characters.',
  'auth/missing-password': 'Please enter a new password.',
  'auth/invalid-password': 'Please choose a password with at least 6 characters.',
  'auth/password-does-not-meet-requirements':
    'That password is too easy to guess. Please use a longer password with a mix of letters and numbers.',
  'auth/password-does-not-meet-requirements-in-app':
    'That password is too easy to guess. Please use a longer password with a mix of letters and numbers.',
  // A code this app has never met (Firebase adds them over time), or no code
  // at all: the request never got as far as Firebase. Both are reported in
  // plain words with a next step — never as a dead end.
  unknown: RESET_UNAVAILABLE_MESSAGE,
  '': RESET_UNAVAILABLE_MESSAGE,
});

// One plain sentence per bucket from `authErrors.js`, used when a code has no
// wording of its own above. Every bucket is covered, so a known code can
// never fall through to a vaguer line.
const KIND_RESET_MESSAGES = Object.freeze({
  credentials: 'Please check the email address and try again.',
  network: NETWORK_GENERIC_MESSAGE,
  'rate-limit': 'Too many requests in a short time. Please wait a minute, then try again.',
  configuration: 'Password reset email is temporarily unavailable. Please try again later or contact support.',
  environment: 'This browser is blocking the request. Please open Seedwel Hub in Chrome, Safari or Edge and try again.',
  cancelled: 'The request was cancelled before the email could be sent. Please try again.',
  account: 'This account cannot be emailed a reset link right now. Please sign in again or contact Seedwel support.',
  'action-code': 'This reset link can no longer be used. Please request a new one.',
  unknown: RESET_UNAVAILABLE_MESSAGE,
});

export const RESET_NOT_SENT_MESSAGE = RESET_UNAVAILABLE_MESSAGE;

// Failures that belong to the second half of the flow — redeeming the link
// from the email and choosing a new password — rather than to sending it.
const ACTION_CODE_CODES = new Set(['auth/invalid-action-code', 'auth/expired-action-code', 'auth/missing-action-code']);
const NEW_PASSWORD_CODES = new Set([
  'auth/weak-password',
  'auth/password-does-not-meet-requirements',
  'auth/password-does-not-meet-requirements-in-app',
  'auth/missing-password',
  'auth/invalid-password',
]);
const REAUTH_CODES = new Set(['auth/requires-recent-login', 'auth/user-token-expired', 'auth/user-mismatch']);

// Codes with which Firebase says that it cannot vouch for a reset link.
// Firebase answers a check of the code in an email with the address the link
// was issued to, or with one of these when the link has expired, has been
// used already, or was never valid. None of them names an account. Any other
// failure of that check is about the check itself (no network, a project
// that could not be reached), not about the link.
const REFUSED_ACTION_CODES = new Set(['auth/invalid-action-code', 'auth/expired-action-code']);

/**
 * The query parameter by which this app itself says, in the address of the
 * reset screen, that the link in hand has expired or was already used. The
 * screen answers it in the words of Firebase's own refusal, and offers no
 * one-tap send for it: an address can be written by anyone.
 */
export const RESET_REFUSAL_PARAM = 'refused';

// The two words by which an address may name a refusal of a link (see
// RESET_REFUSAL_PARAM and resetPageWithRefusal). The two Firebase gives for a
// link it will not have, and no others.
const REFUSAL_WORDS_IN_ADDRESS = Object.freeze({
  expired: 'auth/expired-action-code',
  used: 'auth/invalid-action-code',
});

// The refusals this app knows by name. Firebase names two: the link has
// expired, or it was already used (or was never valid). A refusal with any
// other code is one this app does not know.
const KNOWN_REFUSAL_CODES = new Set(['auth/invalid-action-code', 'auth/expired-action-code']);

/**
 * The query parameter that carries, in an address of the auth screens, the
 * email address a reset link was asked for. The forgot-password form adds it
 * when it sends a link, so that the reset screen can take the person back to
 * the form with the address filled in. It says where a link went and grants
 * nothing.
 */
export const RESET_ADDRESS_PARAM = 'email';

/** The note the log-in screen shows once the password is saved but this device stays signed in to another account. */
export const RESET_KEPT_OTHER_SESSION_MESSAGE =
  'Your password has been changed. This device is still signed in to another account — sign out, then sign in with your new password.';

/** The forgot-password form, where a fresh link is asked for by typing the address. */
export const FORGOT_PASSWORD_PAGE = '/forgot-password';

/**
 * True when Firebase has said that it cannot vouch for a reset link, i.e.
 * that it refused the one-time code. The refusal names no account, so a
 * screen that receives it knows only that the link in hand cannot be used.
 */
export function isRefusedActionLink(error) {
  if (REFUSED_ACTION_CODES.has(String(error?.code || ''))) return true;
  // A refusal that was described on its way here (see withResetDescription)
  // carries the same code in its description.
  return REFUSED_ACTION_CODES.has(String(error?.passwordReset?.code || ''));
}

/**
 * True when a failure is a refusal of a reset link with a code this app
 * knows (it has expired; it was already used or is not valid). `info` is the
 * described failure a screen keeps: its raw code, or the code in its
 * description, decides. A failure that is not a refusal, or a refusal with a
 * code this app has never met, is not known.
 */
export function isKnownLinkRefusal(info) {
  return KNOWN_REFUSAL_CODES.has(String(info?.code || info?.passwordReset?.code || ''));
}

/**
 * The email address named by the address of a screen (see
 * RESET_ADDRESS_PARAM), or '' when there is none that can be an address.
 * `search` is the query string of the address, with or without its "?".
 */
export function typedAddressOf(search) {
  const address = queryValue(search, RESET_ADDRESS_PARAM).trim();
  return isPlausibleEmail(address) ? address : '';
}

/**
 * The address of the reset screen, carrying `email` when that is an address
 * that can be one, and plain otherwise. Used to take a person from the
 * forgot-password form to the reset screen together with the address the link
 * was sent to. Never throws.
 */
export function resetPageWithAddress(email) {
  const address = String(email ?? '').trim();
  if (!isPlausibleEmail(address)) return RESET_PASSWORD_PAGE;
  return `${RESET_PASSWORD_PAGE}?${queryString([[RESET_ADDRESS_PARAM, address]])}`;
}

/**
 * The refusal of a reset link that an address of the reset screen names (see
 * RESET_REFUSAL_PARAM), as the described failure the screen shows — exactly
 * what Firebase's own refusal of that kind turns into. `search` is the query
 * string of the address. Returns null when the address names no refusal this
 * app knows: nothing else in an address can make a screen say that a link
 * has expired.
 */
export function linkRefusalFromAddress(search) {
  const word = queryValue(search, RESET_REFUSAL_PARAM).trim().toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(REFUSAL_WORDS_IN_ADDRESS, word)) return null;
  return describeRefusedActionLink(REFUSAL_WORDS_IN_ADDRESS[word]);
}

/**
 * Firebase's refusal of a reset link — it has expired; it was used already or
 * is not valid — as the described failure a screen shows: the plain words of
 * that refusal, and what to do next. `code` is the code of the refusal. The
 * same description whatever brought the refusal about: the answer of Firebase
 * itself, a word this app wrote into an address, or the refusal of a link
 * that was sent in place of a six-digit code. Any other code is described
 * like any other failure (describePasswordResetError). Never throws.
 */
export function describeRefusedActionLink(code) {
  const refusal = Object.prototype.hasOwnProperty.call(RESET_ERROR_MESSAGES, String(code || ''))
    ? String(code)
    : 'auth/invalid-action-code';
  const info = describePasswordResetError(Object.assign(new Error('The reset link cannot be used.'), { code: refusal }));
  // The description of a refused link: its code is there as a fact about the
  // answer, so a screen knows it is a refusal of the link and no other failure.
  return { ...info, code: refusal };
}

/**
 * The address of the reset screen for a refusal named by `word` — the link
 * that came by itself when a six-digit code could not be mailed, or a code
 * that Firebase itself will not have (see `resetLinkScreenForRefusedCode`).
 * The screen answers it in the words of Firebase's own refusal. Anything but
 * a refusal this app knows is answered as a link that was used already or is
 * not valid, which is true of every code that was refused. Never throws.
 */
export function resetPageWithRefusal(word) {
  const named = String(word ?? '').trim().toLowerCase();
  const refusal = Object.prototype.hasOwnProperty.call(REFUSAL_WORDS_IN_ADDRESS, named) ? named : 'used';
  return `${RESET_PASSWORD_PAGE}?${queryString([[RESET_REFUSAL_PARAM, refusal]])}`;
}

/**
 * The address of the reset screen for the code in `oobCode`, whose check with
 * Firebase has just failed. A refusal of the link itself — it has expired; it
 * was used already or is not valid — is carried to the screen in the address,
 * because the screen is the one place that answers an unusable link, in the
 * same words on every device and whether or not anybody is signed in. Any
 * other failure (no network, a project that could not be reached) is about
 * the check and not about the link, so nothing is carried and '' is returned:
 * the link may well be good, and the caller says so in place.
 *
 * The same holds for the one-time code of a link that came by itself because
 * a six-digit code could not be mailed (see `sendLinkWhenCodeCouldNotBeSent`
 * in src/firebase/auth.js): it is checked where it is opened, and when it is
 * refused the person is taken to the reset screen, which answers an unusable
 * link in the words every device gets for it. Never throws.
 */
export function resetLinkScreenForRefusedCode(oobCode, error) {
  try {
    if (!isRefusedActionLink(error)) return '';
    const code = String(error?.code || error?.passwordReset?.code || '');
    const word = code === 'auth/expired-action-code' ? 'expired' : 'used';
    return `${resetPageWithRefusal(word)}&${queryString([[RESET_ACTION_PARAMS.mode, RESET_CODE_LINK_MODE], [RESET_ACTION_PARAMS.code, String(oobCode ?? '').trim()]])}`;
  } catch {
    return '';
  }
}

/**
 * The sentence about a six-digit code that could not be mailed, for the
 * refusal of a reset link that was sent in its place (see
 * `resetLinkScreenForRefusedCode`). `error` is the refusal as the check of
 * the link threw it (see `verifyResetCodeOfAnyMail` in src/firebase/auth.js).
 * It is '' unless it is one of the two refusals Firebase gives for a link it
 * will not have, and carries the sentence that says how the link came to be
 * sent (see `describeRefusedResetCode`). Never throws.
 */
export function codeMailRefusalMessage(error) {
  try {
    if (!isRefusedActionLink(error)) return '';
    return String(error?.passwordReset?.codeMailFailed || '').trim();
  } catch {
    return '';
  }
}

/**
 * The forgot-password form, filled in with `email` when that is an address
 * that can be one, and empty otherwise. Used to take a person whose reset
 * link was refused back to the form without asking them to type the address
 * again. It never sends anything by itself.
 */
export function forgotPasswordPageWith(email) {
  const address = String(email ?? '').trim();
  if (!isPlausibleEmail(address)) return FORGOT_PASSWORD_PAGE;
  return `${FORGOT_PASSWORD_PAGE}?${queryString([[RESET_ADDRESS_PARAM, address]])}`;
}

/**
 * The refusal of a reset link that was checked in this page, as the described
 * failure the check throws (see `verifyResetCodeOfAnyMail` in
 * src/firebase/auth.js) — and when that link was sent by itself because a
 * six-digit code could not be mailed (`codeMailError`, the failure of the
 * request for that code), with the sentence that says so attached as
 * `codeMailFailed` in the description. `oobCode` is the one-time code of the
 * link. A failure that is not a refusal of the link comes back as it came.
 * The words are those of describeRefusedActionLink, whoever asks. Never
 * throws.
 */
export function describeRefusedResetCode(oobCode, error, codeMailError = null) {
  if (!isRefusedActionLink(error)) return error;
  // The refusal in the words of its reason — expired, or used — and not in
  // the words of the project's own settings: the same on every device.
  const described = describeRefusedActionLink(error.code);
  const aboutTheCode = codeMailError ? codeMailSentenceForRefusedLink(codeMailError) : '';
  if (aboutTheCode) described.codeMailFailed = aboutTheCode;
  const target = error && typeof error === 'object' ? error : new Error('The reset link cannot be used.');
  try {
    target.passwordReset = described;
  } catch {
    // A frozen error object keeps no description.
  }
  return target;
}

// What is said about a six-digit code that could not be mailed, in the
// refusal of the link that was sent in its place and has been refused itself:
// the sentence the mail service gave about the code, and what became of the
// link. '' for any failure that is not about the mail service. Never throws.
function codeMailSentenceForRefusedLink(codeMailError) {
  try {
    const aboutTheCode = String(codeMailError?.message || '').trim();
    if (!aboutTheCode) return '';
    return `${aboutTheCode} A reset link was sent instead, and that link can no longer be used. Ask for a reset again to get a new one.`;
  } catch {
    return '';
  }
}

/** True when a failure means "this link cannot be used — ask for a new one". */
export function isActionCodeError(error) {
  return ACTION_CODE_CODES.has(String(error?.code || ''));
}

/**
 * True when the person can usefully try again straight away. A wrong address,
 * an expired link or a disabled account will not change by pressing the same
 * button again, so screens do not offer it for those.
 */
export function isRetryableResetFailure(info) {
  const kind = info?.kindOfFailure;
  if (kind === 'network' || kind === 'configuration' || kind === 'rate-limit' || kind === 'unknown' || kind === 'unconfirmed') return true;
  // A link Firebase refused is answered by asking for a new link. The check
  // itself got through, so checking the same code again could not change the
  // answer — but on a device that is signed in the screen can send a fresh
  // link in one tap, and says so.
  return Boolean(info?.linkRefused);
}

/** The failure reported when a request was not confirmed, without saying why. */
function failureWithoutAReason() {
  const failure = new Error('The password reset email could not be sent. Please try again.');
  failure.retryFailure = true;
  return failure;
}

/**
 * Turn any failure from the reset flow into what the screen should say.
 *
 * @param {unknown} error
 * @param {{ projectId?: string, hostname?: string, origin?: string }} [context]
 * @returns {{ message: string, detail: string, code: string|null, kind: string,
 *             kindOfFailure: 'invalid-address'|'unconfirmed'|'rate-limit'|'network'|'account'|'configuration'|'action-code'|'unknown',
 *             retryInSeconds: number|null, unconfirmed: boolean, hint: string }}
 */
export function describePasswordResetError(failure, context = {}) {
  // A failure is first made an Error: anything that is not one (a bare
  // string, a function, nothing at all) is described without a code — never
  // by its own text, and a code such a value happens to carry is not trusted.
  // (A string that is itself the whole reason, from a server that answered in
  // words, is kept as the reason.) The screens only ever throw Errors; this is
  // the safety net that makes sure nothing else can reach the person as the
  // text of a function.
  const error =
    typeof failure === 'function'
      ? new Error('')
      : failure instanceof Error
        ? failure
        : new Error(typeof failure === 'string' && failure.trim() ? failure.trim() : '');
  if (!(failure instanceof Error)) {
    error.notAnError = true;
    error.notAnErrorValue = typeof failure;
  }
  const described = describeAuthError(error, context);
  const code = described.code || '';
  let kindOfFailure = 'unknown';
  if (code === 'auth/invalid-email' || code === 'auth/missing-email') kindOfFailure = 'invalid-address';
  else if (UNCONFIRMED_CODES.has(code)) kindOfFailure = 'unconfirmed';
  else if (ACTION_CODE_CODES.has(code)) kindOfFailure = 'action-code';
  else if (described.kind === 'rate-limit') kindOfFailure = 'rate-limit';
  else if (described.kind === 'network') kindOfFailure = 'network';
  else if (described.kind === 'account') kindOfFailure = 'account';
  else if (described.kind === 'configuration') kindOfFailure = 'configuration';

  const unconfirmed = kindOfFailure === 'unconfirmed';
  let message = RESET_ERROR_MESSAGES[code];
  if (!message) {
    if (unconfirmed) {
      message = RESET_NOT_SENT_MESSAGE;
    } else {
      // `described.kind` is 'unknown' for a code Firebase has added since this
      // app was written, and for a failure that carried no code at all. Both
      // are reported in plain words with a next step — never as a dead end.
      message = KIND_RESET_MESSAGES[described.kind] || RESET_UNAVAILABLE_MESSAGE;
    }
  }

  // A second sentence only where it changes what the person should do next.
  let detail = '';
  if (kindOfFailure === 'rate-limit') detail = 'The limit protects your account, so please do not keep tapping.';
  else if (kindOfFailure === 'network') detail = 'Nothing was sent, so it is safe to try again once you are online.';
  else if (kindOfFailure === 'unconfirmed') {
    detail = 'If an account exists for this address, it may still arrive in a few minutes — also check your spam folder.';
  } else if (kindOfFailure === 'invalid-address') detail = 'Check for a typo in the address.';
  else if (kindOfFailure === 'action-code') {
    detail =
      code === 'auth/expired-action-code'
        ? 'Reset links are only valid for a short time. A new link works as soon as you ask for it.'
        : 'Each reset link works once, and only the newest one is valid.';
  } else if (NEW_PASSWORD_CODES.has(code)) detail = 'Your password has not been changed yet.';
  else if (code === 'auth/no-password-credential') detail = 'Your sign-in is managed by that provider and stays unchanged.';
  else if (REAUTH_CODES.has(code)) detail = 'This keeps your account safe if someone else is using your device.';
  else if (code === 'auth/user-disabled') detail = 'Your password has not been changed. Support can tell you why the account was disabled.';
  else if (kindOfFailure === 'account') detail = 'Please sign in again, then retry.';

  const rateLimited = kindOfFailure === 'rate-limit';
  return {
    message,
    detail,
    code: described.code,
    kind: described.kind,
    kindOfFailure,
    retryInSeconds: rateLimited ? RESET_COOLDOWN_SECONDS : null,
    unconfirmed,
    hint: described.hint,
  };
}

/**
 * Run one complete reset request and never throw.
 *
 * Every screen that offers a password reset (Settings → Password, the
 * forgot-password screen, and the "send it anyway" offer after registration)
 * goes through this function, so they cannot drift apart in what they send,
 * how they treat failures, or what they tell the person. The transport is
 * injected, which keeps this module pure and testable in Node.
 *
 * @param {object} input
 * @param {string} input.email
 * @param {Function} input.send                (email, settings) => Promise
 * @param {Function} [input.fallbackSend]      (email) => Promise
 * @param {string} [input.continueOrigin]
 * @param {boolean} [input.skipContinueUrl]    server-side fallback path
 * @param {{ projectId?: string, hostname?: string, origin?: string }} [input.context]
 * @returns {Promise<{ sent: true, email: string, retried: boolean, via: string,
 *                     message: string }>}
 *        or rejects with an `error` whose `passwordReset` property carries the
 *        `describePasswordResetError` result — so callers get the same
 *        structured copy without importing anything else.
 */
export async function requestPasswordResetEmail({
  email,
  send,
  fallbackSend,
  continueOrigin = APP_ORIGIN,
  skipContinueUrl = false,
  context = {},
}) {
  const request = buildPasswordResetRequest(email, { continueOrigin, includeContinueUrl: !skipContinueUrl });
  if (!request.ok) throw withResetDescription(request.error, context);

  try {
    if (skipContinueUrl) {
      const run = typeof fallbackSend === 'function' ? fallbackSend : () => send(request.email, undefined);
      await run(request.email);
      return { sent: true, email: request.email, retried: false, via: 'server-request', message: passwordResetSentMessage(request.email) };
    }
    await send(request.email, request.actionCodeSettings);
    return {
      sent: true,
      email: request.email,
      retried: false,
      via: 'continue-url',
      message: passwordResetSentMessage(request.email),
    };
  } catch (error) {
    if (skipContinueUrl || !shouldRetryWithoutContinueUrl(error)) throw withResetDescription(error, context);
    const retry = typeof fallbackSend === 'function' ? fallbackSend : () => send(request.email, undefined);
    // Made from a function variable, and a failure without a reason never
    // replaces the first one (see `deliverPasswordResetEmail`).
    const runTheRetry = retry;
    let answerOfTheRetry;
    try {
      answerOfTheRetry = await runTheRetry(request.email);
    } catch (retryError) {
      throw withResetDescription(retryError instanceof Error && !retryError.retryFailure ? retryError : failureWithoutAReason(), context);
    }
    // An answer that is the sender again, or a function, is the sender
    // failing without an error — not a send (see `deliverPasswordResetEmail`).
    if (answerOfTheRetry === retry) {
      const failure = failureWithoutAReason();
      if (typeof retry.code === 'string' && retry.code) failure.code = retry.code;
      throw withResetDescription(failure, context);
    }
    return {
      sent: true,
      email: request.email,
      retried: true,
      via: 'default-return-page',
      message: passwordResetSentMessage(request.email),
    };
  }
}

/** Attach the user-safe description to an error so callers never re-derive it. */
export function withResetDescription(error, context = {}) {
  const target = error instanceof Error ? error : new Error(String(error || 'Password reset failed.'));
  target.passwordReset = describePasswordResetError(target, context);
  return target;
}

/** Read the description back off an error, deriving one if it is missing. */
export function resetFailureInfo(error, context = {}) {
  if (error?.passwordReset?.message) return error.passwordReset;
  return describePasswordResetError(error, context);
}

/** Standard success copy, with the destination named when we know it. */
export function passwordResetSentMessage(email) {
  const address = String(email ?? '').trim();
  return address
    ? `Password reset email sent to ${address}. Please check your inbox.`
    : 'Password reset email sent. Please check your inbox.';
}

/**
 * The second sentence after a successful send. "Check your inbox" alone is
 * where people give up when the mail is slow, so every screen also says where
 * else to look, in the same words.
 */
export const PASSWORD_RESET_SPAM_HINT =
  'If it does not arrive within a few minutes, look in your spam or junk folder — the email comes from Seedwel Hub. The link works once and expires shortly.';
