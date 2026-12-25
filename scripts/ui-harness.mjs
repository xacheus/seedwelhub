// Mount harness for the real React screens, used by verify-password-reset-ui.mjs.
//
// Why this exists: the password-reset defect was a UI defect. The pure rules in
// `src/utils/passwordReset.js` can be proven in Node, but "Send Password Reset
// Email" still failed on screen because nothing ever rendered the screens and
// pressed the button. This file mounts the real components from `src/pages` and
// `src/components/auth` in a jsdom document, with:
//
//   * the real React, ReactDOM and React Router from node_modules — one shared
//     instance for the harness and for every component;
//   * the project's own Vite server in middleware mode for JSX and imports, so
//     the code under test is exactly the code that ships;
//   * `src/firebase/auth.js` replaced by a recording stand-in whose answers a
//     test decides (sent, rate-limited, offline, …). The real Firebase SDK is
//     never loaded, so no test can send a mail or touch a project;
//   * Firestore and the user/notification/business services replaced by no-ops
//     that record what was written.
//
// Nothing in `src/` knows this file exists.
//
// How it is started matters:
//
//   1. jsdom is installed on the Node globals *before* React is loaded. React
//      DOM decides at load time whether it is running in a document, and which
//      events to listen for, by looking for `window` and `document`.
//   2. React's development build is used — its `act()` is what lets a test press
//      a button and then read the screen, exactly as after a real tap. This is
//      why `NODE_ENV=development` is required (see `installDomGlobals`).
//   3. One detail of that build has to be switched off, because it would
//      otherwise show a screen no visitor sees: development-only output
//      (`import.meta.env.DEV`) is false, as in the production build. The
//      ?authDebug=1 switch still works.
//
//      A screen is also given a moment to finish starting up before a check
//      presses anything on it (`mount` settles), as it has in a browser between
//      being drawn and being tapped.
//
// A suite file imports this module, calls `createHarness()` and drives the
// screens through what it returns, in its own process:
//
//      NODE_ENV=development node scripts/<suite>.mjs
//
// (`--run-suite <file>` starts a suite file the same way and prints its result;
// `runSuiteInThisProcess` is the same thing as a function. `runSuiteInChild`,
// which starts that in a second process, is NOT relied on anywhere: the child
// it starts has been seen to wait for ever without running a single check.)

import path from 'node:path';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const require = createRequire(import.meta.url);
export const root = process.cwd();
const SCRIPTS = path.resolve(root, 'scripts');

// --- The recording stand-ins -------------------------------------------------
// `behaviour[name]` is a function that decides the answer; `calls` records every
// call in order. Both are read through `globalThis` so the stand-in modules
// below and the test always see the same objects.

// What Firebase says about a reset code unless a check says otherwise: the
// address the code was issued to, or its refusal for one it never issued.
function answerForCode(code) {
  const address = stub.linkAddresses.get(String(code));
  return address === undefined ? codeError('auth/invalid-action-code') : address;
}

export const stub = {
  calls: [],
  behaviour: {},
  notifications: [],
  toasts: [],
  // Names whose answer always comes on a later turn, as a network answer does.
  asyncNames: new Set(),
  /** Set the answer of one auth function. */
  when(name, fn) {
    this.behaviour[name] = fn;
  },
  /**
   * The next call of `name` is held open until the test calls the function this
   * returns — the screen can then be inspected *during* the request.
   */
  hold(name) {
    let release;
    const held = new Promise((resolve) => {
      release = resolve;
    });
    this.behaviour[name] = (...args) => {
      // The recording stand-in has already noted the call; mark it as still
      // waiting for its answer.
      const call = this.calls[this.calls.length - 1] || { name, args };
      call.pending = true;
      // The answer is read when the request was made, as it was when the real
      // call went out — so a test can change what the *next* call gets before
      // it lets this one finish.
      const answer = this.heldAnswer;
      this.heldAnswer = undefined;
      return held.then(() => {
        call.pending = false;
        return typeof answer === 'function' ? answer(...args) : answer;
      });
    };
    this.heldAnswer = undefined;
    return (answer) => {
      if (answer !== undefined) this.heldAnswer = answer;
      release();
    };
  },
  callsTo(name) {
    return this.calls.filter((call) => call.name === name);
  },
  // The address each one-time reset code stands for, as Firebase would answer
  // when asked about a link it accepts. A code that was never issued is
  // refused, with the answer Firebase gives for one it does not know. A check
  // opens a link with a code of its own by saying whose it is (linkFor).
  linkAddresses: new Map(),
  /** Say which address a reset code was issued to. */
  linkFor(code, email) {
    this.linkAddresses.set(String(code), email);
  },
  reset() {
    this.calls.length = 0;
    this.notifications.length = 0;
    this.toasts.length = 0;
    this.asyncNames.clear();
    // The code every check opens a valid link with is issued to the account
    // the device is signed in with, unless the check says otherwise.
    this.linkAddresses.clear();
    for (const key of Object.keys(this.behaviour)) delete this.behaviour[key];
    // Who is signed in to this device, until a check says otherwise. A
    // device that is signed in is how the app is met when the fault was
    // reported, so that is the default; a check about a signed-out visitor
    // says so through its own `open…` helper.
    auth.currentUser = DEFAULT_ACCOUNT;
    this.signedInAs = DEFAULT_ACCOUNT;
  },
};

// --- Small building blocks for answers ---------------------------------------

/** What the real `sendPasswordReset` resolves with when the mail went out. */
export function sentResult(email, extra = {}) {
  return { sent: true, email, retried: false, via: 'continue-url', local: false, ...extra };
}

/** A Firebase user, signed in with an email address and a password. */
export function passwordUser(extra = {}) {
  return { uid: 'u1', email: 'chanda@example.com', emailVerified: true, providerData: [{ providerId: 'password' }], ...extra };
}

/**
 * The profile document that belongs to a signed-in user, as the settings
 * screen reads it. The address is the user's own, never a fixed one.
 */
export function profileOf(user) {
  return {
    uid: user?.uid || 'u1',
    email: typeof user?.email === 'string' ? user.email : '',
    name: 'Chanda',
    role: 'user',
    notificationPrefs: {},
  };
}

/** A Firebase user whose account signs in through Google and has no password. */
export function googleUser(extra = {}) {
  return { uid: 'u2', email: 'chanda@gmail.com', emailVerified: true, providerData: [{ providerId: 'google.com' }], ...extra };
}

/**
 * What the real `sendPasswordReset` throws: the error, carrying the same
 * description the real function attaches. `describe` is
 * `describePasswordResetError` from `src/utils/passwordReset.js`.
 */
export function describedError(describe, code, extra = {}) {
  const error = codeError(code);
  error.passwordReset = { ...describe(error, { projectId: 'phiko-trading' }), ...extra };
  return error;
}

/** An answer that succeeds with `result`. */
export const resolvesWith = (result) => async () => (typeof result === 'function' ? result() : result);
/** An answer that fails with `error`. */
export const rejectsWith = (error) => async () => {
  throw typeof error === 'function' ? error() : error;
};

export const auth = { currentUser: null, authStateReady: async () => {} };

/** The auth error Firebase would reject with. */
export function codeError(code, message) {
  return Object.assign(new Error(message || `Firebase: ${code}`), { code });
}

// The account a device is signed in with unless a check says otherwise: a
// Firebase user with an email address and a password.
export const DEFAULT_ACCOUNT = Object.freeze(passwordUser());

// The timers started through the document's `setTimeout`, and through
// `requestAnimationFrame` (which this harness builds on `setTimeout`), so that
// a screen being taken down can take its own timers down with it.
const timerIds = new Set();

// A screen that is looked at the very moment it appears (`settle: 0`) sees
// what a person sees the instant the page is drawn: the request it made as it
// appeared is still on its way. That is true in a browser, where a tap comes
// a long time after the page was drawn, and it must be true here, where the
// next line of the test runs in the same millisecond. So an answer is not
// delivered until a moment has passed since the last such look — a few
// milliseconds of the clock, counted in this process, with no timer to wait
// for.
const ANSWER_NOT_BEFORE_MS = 4;
let lookedAtInstant = 0;
function answerTime() {
  return Math.max(Date.now() + 2, lookedAtInstant + ANSWER_NOT_BEFORE_MS);
}

// A screen that throws while it is drawn is noted here by the harness itself.
// React prints a thrown error only from its own console handling, and this
// harness puts a console in place that prints nothing of it — so a screen
// that fell over would otherwise be on the test only as an empty page. The
// note is printed by `mount`, where the draw that failed is known.
const consoleOfProcess = globalThis.console;
let drawFailure = null;
let reportedDraws = new WeakSet();
function watchDraw() {
  if (typeof window === 'undefined' || window.Error?.name === 'ReportedDrawError') return;
  const NativeError = window.Error;
  window.Error = class ReportedDrawError extends NativeError {
    constructor(message, ...rest) {
      super(message, ...rest);
      try {
        const text = String(message);
        if (!reportedDraws.has(this) && /The above error occurred|uncaught error/i.test(text)) {
          reportedDraws.add(this);
          drawFailure = new Error('caught here; cause ' + String(this.cause?.stack || this.cause) + '\nmessage ' + text).stack;
        }
      } catch {
        /* noting must never change what the screen does */
      }
    }
  };
}

// The timers of Node itself, taken before the test document's replace them.
// The stand-in auth module below waits on these too, through the harness:
// nothing it does may depend on which `setTimeout` the document put in place,
// because a screen's own timers are all cleared the moment it is taken down.
const nodeSetTimeout = globalThis.setTimeout;
const nodeClearTimeout = globalThis.clearTimeout;
function deliverAt(time, deliver) {
  if (Date.now() >= time) deliver();
  else nodeSetTimeout(deliver, time - Date.now());
}
/** Wait `ms` milliseconds of real time, then go on (Node's timer, not the document's). */
function wait(ms) {
  return new Promise((resolve) => {
    nodeSetTimeout(resolve, ms);
  });
}

// What `src/firebase/auth.js` exports, minus the SDK. The pure helpers are the
// real ones, imported from the real modules.
const AUTH_STUB = `
import {
  describePasswordResetError,
  isPasswordResetCompletion as isCompletion,
  hasPasswordResetCode as hasCode,
  isPlausibleEmail,
  RESET_ADDRESS_PARAM,
  RESET_CODE_LINK_MODE,
  RESET_PASSWORD_PAGE,
  describeRefusedResetCode,
  resetLinkScreenForRefusedCode,
} from '@SRC@src/utils/passwordReset.js';
import { federatedProviderLabel } from '@SRC@src/utils/passwordResetTransport.js';
import { describeAuthError, RESET_CODE_MAIL_UNAVAILABLE_MESSAGE } from '@SRC@src/utils/authErrors.js';
import { codeDeliveryUnavailable, isAccountRefusal } from '@AUTH_RULES@';
const harness = globalThis.__uiHarness;
export const auth = harness.auth;
const { deliverAt, answerTime, codeError, wait } = harness;
// When an answer is due, how to deliver it, and the shape of a Firebase
// refusal — handed in by the harness itself, because the test document
// replaces the globals they would otherwise come from.
export { isCompletion as isPasswordResetCompletion, hasCode as hasPasswordResetCode };
// Every call is recorded. A real Firebase Auth call always answers on a later
// turn (it goes over the network), so the stand-in does too: an answer for one
// of these names is delivered after a real wait, whatever the test returned.
//
// A screen that is taken down while a request is still on its way (a person
// who left, a check that ran out of time) never hears back: nothing of that
// screen's own may go on running after it, and a process whose checks are done
// can end. The wait itself is the harness's own, on the timers
// of Node itself, so it is never one of the screen's own.

// The auth functions that go over the network: their answer always arrives on
// a later turn, as Firebase's does. A screen that is looked at the moment it
// appears sees the request still on its way, never the answer. A check that
// holds a request open, or asks for the same of another name, adds to this.
const NETWORK_CALLS = new Set(['sendPasswordReset', 'signIn', 'createUser', 'requestVerificationOtp', 'verifyPasswordResetCode', 'verifyResetCodeOfAnyMail', 'completePasswordReset', 'logout', 'requestPasswordResetOtp', 'confirmPasswordReset']);
// Ask the test what this call answers: its own answer (stub.when), else the
// answer the harness knows (the fallback).
function asked(name, args, fallback) {
  const decide = harness.stub.behaviour[name];
  return typeof decide === 'function' ? decide(...args) : decide === undefined ? fallback : decide;
}

function run(name, args, fallback) {
  harness.stub.calls.push({ name, args });
  let result = asked(name, args, fallback);
  if (NETWORK_CALLS.has(name) || harness.stub.asyncNames.has(name)) {
    // The answer is worked out at once, as the test wrote it, and then handed
    // over after a real wait, on a later turn, as a network answer is. A
    // request that fails without an answer of its own still fails, as the
    // real call does, with an error and not with a bare value.
    // The answer may be an error thrown on the spot (a code Firebase never
    // issued) or a promise that rejects; both become one shape, at once, so
    // that no rejection is ever left without a handler for a turn.
    let answer;
    try {
      answer =
        result && typeof result.then === 'function'
          ? result.then(
              (value) => ({ ok: true, value }),
              (error) => ({ ok: false, error: error ?? new Error(name + ' failed.') }),
            )
          : Promise.resolve({ ok: true, value: result });
    } catch (error) {
      answer = Promise.resolve({ ok: false, error: error ?? new Error(name + ' failed.') });
    }
    const due = answerTime();
    result = new Promise((resolve, reject) => {
      // The refusal is handled here and turned into an answer of its own
      // shape, so it is never an unhandled rejection meanwhile.
      answer.then((outcome) => {
        deliverAt(due, () => {
          if (!harness.isMounted()) return;
          // undefined is "no answer of its own was given for this call" (see
          // asked): the answer the real call gives when nothing stops it. A
          // real Firebase Auth call never resolves to undefined, so a screen
          // was left holding an answer it could not use. A call that has no
          // answer to give either (completePasswordReset, logout) resolves
          // with undefined all the same, as it always did.
          if (outcome.ok) resolve(outcome.value === undefined && fallback !== undefined ? fallback : outcome.value);
          else reject(outcome.error);
        });
      });
    });
  }
  return result;
}
export function createUser(...a) { return run('createUser', a, undefined); }
export function signIn(...a) { return run('signIn', a, undefined); }
// Signing out ends the session on this device, as the real call does:
// whoever was signed in as the current user is signed out, and Firebase says
// so from then on. (A check that stands in its own answer for logout still
// gets that answer; it only does not have to say what happens to the session.)
// The stub's own stored session is left to the check: that is what the check
// has told the harness, not something a screen may change.
export function logout(...a) {
  const done = run('logout', a, undefined);
  if (!harness.auth.currentUser) return done;
  return Promise.resolve(done).then((value) => {
    harness.auth.currentUser = null;
    return value;
  });
}
export const signOut = logout;
export function subscribeToAuth(...a) { return run('subscribeToAuth', a) || (() => {}); }
export const onAuthStateChanged = subscribeToAuth;
export function requestVerificationOtp(...a) { return run('requestVerificationOtp', a, undefined); }
export function verifyVerificationOtp(...a) { return run('verifyVerificationOtp', a, undefined); }
// The same classifier the log-in screen uses, from the real module.
export function authErrorInfo(error) { return describeAuthError(error); }
export { describeAuthError };
export function friendlyAuthError(error) { return describeAuthError(error).message; }
export function isEmailVerified() { return Boolean(auth.currentUser?.emailVerified); }
export function syncProfile(...a) { return run('syncProfile', a) ?? Promise.resolve(null); }
export function getCurrentUser() { return auth.currentUser; }
export function waitForAuthReady(...a) { return run('waitForAuthReady', a) ?? Promise.resolve(auth.currentUser); }
export async function sendPasswordReset(...a) { return run('sendPasswordReset', a, undefined); }
// What Firebase answers for a password-reset code. A link Firebase accepts
// is answered with the address the link was issued to — as the real call is.
// An unknown code is refused; a check's own answer (stub.when) comes first.
// The code is answered for on the same terms as any other request that goes
// over the network (see run): the test's own answer, else the one Firebase
// would give for this code; delivered on a later turn, and only to a screen
// that is still on display.
export function verifyPasswordResetCode(...a) {
  // The code GOOD stands for the account this device is signed in with, as
  // Firebase would answer for a link mailed to that account.
  if (String(a[0]) === 'GOOD' && !harness.stub.linkAddresses.has('GOOD')) harness.stub.linkFor('GOOD', harness.auth.currentUser?.email || harness.stub.signedInAs?.email || harness.defaultAccountEmail);
  return run('verifyPasswordResetCode', a, harness.answerForCode(a[0]));
}
export function completePasswordReset(...a) { return run('completePasswordReset', a, undefined); }
// The six-digit code flow of the forgot-password screen. Both requests go to
// this app's own server (api/send-reset-code.js, api/confirm-reset.js), so
// both answer on a later turn like every other network call, and a check
// decides the answer (stub.when). The rules around them are the real ones
// (src/firebase/auth.js): which failure means "the mail service could not
// send the code" — the two answers for which a link is sent instead — and
// what a link that was sent in its place says.
export { codeDeliveryUnavailable, isAccountRefusal };
export const CODE_MAIL_UNAVAILABLE_MESSAGE = RESET_CODE_MAIL_UNAVAILABLE_MESSAGE;
// What a request for a code answers when no check says otherwise: the server
// has sent one (the same shape as the real answer, requestPasswordResetOtp in
// src/firebase/auth.js), for the address that was asked for.
function codeSentAnswer(address) {
  const plain = String(address ?? '').trim();
  const at = plain.indexOf('@');
  const masked = at > 1 ? plain[0] + '••••' + plain.slice(at) : plain;
  return { status: 'sent', via: 'brevo', maskedEmail: masked, expiresInSeconds: 600, cooldownSeconds: 60 };
}
export function requestPasswordResetOtp(...a) { return run('requestPasswordResetOtp', a, codeSentAnswer(a[0])); }
// The link that takes the place of a code that could not be mailed. It is a
// network call like the one above, so its answer arrives on a later turn too.
// The real call notes the one-time code of the link it has just sent (see
// noteLinkSentForACode): here the code is whatever the answer names.
export function sendLinkWhenCodeCouldNotBeSent(...a) {
  const answer = Promise.resolve(run('sendLinkWhenCodeCouldNotBeSent', a, undefined));
  return answer.then((result) => {
    const link = result === undefined ? { ...codeSentAnswer(a[0]), status: 'link-sent', via: 'firebase', expiresInSeconds: 0 } : result;
    if (link && link.oobCode && a[1]) noteLinkSentForACode(link.oobCode, a[1]);
    return link;
  });
}
export function confirmPasswordReset(...a) {
  return Promise.resolve(run('confirmPasswordReset', a, undefined)).then(async (value) => {
    // A password that was changed ends the sessions of that account: the
    // stand-in's own stored session is let go of, as the real call does.
    const account = harness.auth.currentUser;
    if (account && a[0] && String(a[0].email ?? '').toLowerCase() === String(account.email ?? '').toLowerCase()) {
      harness.stub.calls.push({ name: 'logout', args: [] });
      harness.auth.currentUser = null;
    }
    return value;
  });
}
// The page a code mail's link returns to — the same rule as the real call,
// without the origin of the site in front (there is no site here).
export function codeMailReturnPage(email) {
  const address = String(email ?? '').trim();
  const start = RESET_PASSWORD_PAGE + '?mode=' + RESET_CODE_LINK_MODE;
  return isPlausibleEmail(address) ? start + '&' + RESET_ADDRESS_PARAM + '=' + encodeURIComponent(address) : start;
}
export { resetLinkScreenForRefusedCode };
// The check of a link that may have been sent in place of a six-digit code
// that could not be mailed: the same check, and when the link is refused the
// refusal is described — in the words of the refusal's reason, and, for a
// link this page sent for that reason, with what became of the code (the
// real rule, describeRefusedResetCode). Which links those are is noted here,
// by the stand-in for sendLinkWhenCodeCouldNotBeSent, from the answer a check
// gave for it.
const linksSentForACode = new Map();
export function noteLinkSentForACode(oobCode, codeMailError) {
  const code = String(oobCode ?? '').trim();
  if (!code) return false;
  linksSentForACode.set(code, codeMailError || null);
  return true;
}
export async function verifyResetCodeOfAnyMail(oobCode) {
  try {
    return await verifyPasswordResetCode(oobCode);
  } catch (error) {
    const code = String(oobCode ?? '').trim();
    if (error && (error.code === 'auth/invalid-action-code' || error.code === 'auth/expired-action-code')) {
      return Promise.reject(describeRefusedResetCode(code, error, linksSentForACode.get(code) || null));
    }
    // Any other failure of the check is described as every reset failure is.
    const info = error?.passwordReset?.message ? error.passwordReset : describePasswordResetError(error, authDiagnostics());
    const target = error && typeof error === 'object' ? error : new Error(String(error));
    target.passwordReset = info;
    return Promise.reject(target);
  }
}
export function federatedProviderForEmail(...a) { return run('federatedProviderForEmail', a) ?? Promise.resolve(''); }
export function authDiagnostics() { return { projectId: 'phiko-trading' }; }
export function hasPasswordCredential(user) {
  if (!user) return false;
  const ids = (user.providerData || []).map((entry) => entry.providerId);
  return ids.length ? ids.some((id) => id === 'password' || id === 'email') : Boolean(user.email);
}
export function linkedProviderLabel(user) { return federatedProviderLabel(user); }
// Same discipline as the real function: the description travels on the error,
// and the cause is written to the developer console once, here.
export function passwordResetErrorInfo(error) {
  const info = error?.passwordReset?.message ? error.passwordReset : describePasswordResetError(error, authDiagnostics());
  if (error?.passwordReset?.message) return info;
  console.error('[auth log] password-reset ' + info.kindOfFailure + ' failure (' + (info.code || 'no code') + ')');
  return info;
}
`;

const FIRESTORE_STUB = `
export const db = {};
export const collection = () => ({});
export const doc = () => ({});
export const addDoc = async () => ({ id: 'x' });
export const setDoc = async () => {};
export const updateDoc = async () => {};
export const deleteDoc = async () => {};
export const getDoc = async () => ({ exists: () => false, data: () => null });
export const getDocs = async () => ({ docs: [], empty: true, forEach() {} });
export const getCountFromServer = async () => ({ data: () => ({ count: 0 }) });
export const query = (...a) => a;
export const where = () => ({});
export const orderBy = () => ({});
export const limit = () => ({});
export const startAfter = () => ({});
export const serverTimestamp = () => 0;
export const onSnapshot = () => () => {};
export const increment = (n) => n;
export const arrayUnion = (...a) => a;
export const arrayRemove = (...a) => a;
export const deleteField = () => null;
export const writeBatch = () => ({ set() {}, update() {}, delete() {}, commit: async () => {} });
export const runTransaction = async (fn) => fn({ get: async () => ({ exists: () => false }), set() {}, update() {}, delete() {} });
export const Timestamp = { fromMillis: (ms) => ({ toDate: () => new Date(ms) }), now: () => ({ toDate: () => new Date() }) };
export const ensureUserDocument = async () => ({});
export const getUser = async () => null;
export const subscribeToUserDoc = () => () => {};
export const updateUser = async () => {};
export const createNotification = async (notification) => { globalThis.__uiHarness.stub.notifications.push(notification); return {}; };
export const getBusinessesByOwner = async () => [];
export const getLowDataMode = () => false;
export const setLowDataMode = () => false;
`;

// The two context objects, and the components that provide them, are built here
// on the harness's React and handed to the screens in place of the app's
// modules. A context created inside Vite's module runner would be a different
// object from the one the harness renders, and every `useAuth()` would read the
// default value instead of the signed-in account a test asked for.
const CONTEXT_STUB = `
export const AuthContext = globalThis.__uiHarness.AuthContext;
export const ToastContext = globalThis.__uiHarness.ToastContext;
export const AuthProvider = ({ children }) => children;
export const ToastProvider = globalThis.__uiHarness.ToastProvider;
export function useAuth() { return globalThis.__uiHarness.useAuth(); }
export function useToast() { return globalThis.__uiHarness.useToast(); }
`;

const REQUIRE_MODULE = "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);";
// The history a memory router is built on. React Router exports it from
// 'react-router' itself ('react-router-dom' only passes the hooks and the
// components on).
const createMemoryHistory = require('react-router').UNSAFE_createMemoryHistory;
// One React, one router, one ReactDOM, shared by the harness and the components.
const destructured = (names, from) => names.map((name) => `export const ${name} = ${from}.${name};`).join('\n');
// The stand-in for 'react-router-dom', as source text (see REACT_WRAPPERS).
//
// The router itself is the real one. Its two hooks by which a screen reads
// and changes the address — `useLocation` and `useNavigate` — are wrapped, so
// that the address bar of the test document follows the router exactly as a
// browser's address bar does. The two are never allowed to disagree, on any
// screen, in any order of checks. (When they could, the home layout sent a
// visitor whose router said "/" back to the address the bar still showed —
// and that could be a loop no check ever came back from.)
const REACT_WRAPPERS = {
  react: [
    'react',
    `${REQUIRE_MODULE}
const React = require(@MODULE@);
export default React;
${destructured(['Children', 'Component', 'Fragment', 'Profiler', 'PureComponent', 'StrictMode', 'Suspense', 'act', 'cache', 'cloneElement', 'createContext', 'createElement', 'createRef', 'forwardRef', 'isValidElement', 'lazy', 'memo', 'startTransition', 'useCallback', 'useContext', 'useDebugValue', 'useDeferredValue', 'useEffect', 'useId', 'useImperativeHandle', 'useInsertionEffect', 'useLayoutEffect', 'useMemo', 'useReducer', 'useRef', 'useState', 'useSyncExternalStore', 'useTransition', 'version'], 'React')}
`,
  ],
  'react-jsx': [
    'react/jsx-runtime',
    `${REQUIRE_MODULE}
const runtime = require(@MODULE@);
export default runtime;
${destructured(['Fragment', 'jsx', 'jsxs'], 'runtime')}
`,
  ],
  'react-dom': [
    'react-dom',
    `${REQUIRE_MODULE}
const ReactDOM = require(@MODULE@);
export default ReactDOM;
${destructured(['createPortal', 'flushSync', 'preconnect', 'prefetchDNS', 'preinit', 'preinitModule', 'preload', 'preloadModule', 'requestFormReset', 'unstable_batchedUpdates', 'useFormState', 'useFormStatus', 'version'], 'ReactDOM')}
`,
  ],
  'react-dom-client': [
    'react-dom/client',
    `${REQUIRE_MODULE}
const client = require(@MODULE@);
export default client;
${destructured(['createRoot', 'hydrateRoot'], 'client')}
`,
  ],
};

// The stand-in for 'react-router-dom', as source text (see REACT_WRAPPERS).
//
// The router itself is the real one. Its two hooks by which a screen reads
// and changes the address — `useLocation` and `useNavigate` — are wrapped, so
// that the address bar of the test document follows the router exactly as a
// browser's address bar does. The two are never allowed to disagree, on any
// screen, in any order of checks. (When they could, the home layout sent a
// visitor whose router said "/" back to the address the bar still showed —
// and that could be a loop no check ever came back from.)
const ROUTER_STUB = `
${REQUIRE_MODULE}
const realRouter = require(@MODULE@);
// The router's own module object is frozen (it is the module of the project's
// own Vite server, for every file that imports 'react-router-dom'), so what
// is handed on here as "the router" is an object of this harness's own with
// everything of the real one — and the way the app asks for one of its
// screens (lazy), which the harness puts in place while a page is on display
// (see recordedScreen). A check that imports 'react-router-dom' itself gets
// this same object. (This version of the router has no lazy of its own: what
// lazy does is put the screen behind a suspension point, which is React's.
// It is put on as a property that can be written to, because the harness
// writes to it.)
const router = Object.assign({}, realRouter);
export default router;
try {
  Object.defineProperty(router, 'lazy', { value: realRouter.lazy || globalThis.__uiHarness.React.lazy, writable: true, enumerable: true, configurable: true });
} catch {
  /* a router that cannot take it is left as it is */
}
const harnessHere = globalThis.__uiHarness;
// The way the app asks for one of its screens: lazy, as React makes it. The
// harness puts its own in place on "the router" for as long as a page is on
// display (see recordedScreen); the name is passed on to it from here, because
// a named export of a module cannot be written to. (This version of the
// router has no lazy of its own: what lazy does is put the screen behind a
// suspension point, which is React's.)
export const lazy = (load) => router.lazy(load);
// And everything else of the real router, each under its own name, as the
// real 'react-router-dom' exports it. (Without these, every file of the app
// that named one of its exports, useNavigate for one, was given
// nothing for it: only the default export and lazy were named here, and the
// screens could not be drawn at all.)
export const Await = router.Await;
export const BrowserRouter = router.BrowserRouter;
export const Form = router.Form;
export const HashRouter = router.HashRouter;
export const HydratedRouter = router.HydratedRouter;
export const IDLE_BLOCKER = router.IDLE_BLOCKER;
export const IDLE_FETCHER = router.IDLE_FETCHER;
export const IDLE_NAVIGATION = router.IDLE_NAVIGATION;
export const Link = router.Link;
export const Links = router.Links;
export const MemoryRouter = router.MemoryRouter;
export const Meta = router.Meta;
export const NavLink = router.NavLink;
export const Navigate = router.Navigate;
export const NavigationType = router.NavigationType;
export const Outlet = router.Outlet;
export const PrefetchPageLinks = router.PrefetchPageLinks;
export const Route = router.Route;
export const Router = router.Router;
export const RouterContextProvider = router.RouterContextProvider;
export const RouterProvider = router.RouterProvider;
export const Routes = router.Routes;
export const Scripts = router.Scripts;
export const ScrollRestoration = router.ScrollRestoration;
export const ServerRouter = router.ServerRouter;
export const StaticRouter = router.StaticRouter;
export const StaticRouterProvider = router.StaticRouterProvider;
export const UNSAFE_AwaitContextProvider = router.UNSAFE_AwaitContextProvider;
export const UNSAFE_DataRouterContext = router.UNSAFE_DataRouterContext;
export const UNSAFE_DataRouterStateContext = router.UNSAFE_DataRouterStateContext;
export const UNSAFE_ErrorResponseImpl = router.UNSAFE_ErrorResponseImpl;
export const UNSAFE_FetchersContext = router.UNSAFE_FetchersContext;
export const UNSAFE_FrameworkContext = router.UNSAFE_FrameworkContext;
export const UNSAFE_LocationContext = router.UNSAFE_LocationContext;
export const UNSAFE_NavigationContext = router.UNSAFE_NavigationContext;
export const UNSAFE_RSCDefaultRootErrorBoundary = router.UNSAFE_RSCDefaultRootErrorBoundary;
export const UNSAFE_RemixErrorBoundary = router.UNSAFE_RemixErrorBoundary;
export const UNSAFE_RouteContext = router.UNSAFE_RouteContext;
export const UNSAFE_ServerMode = router.UNSAFE_ServerMode;
export const UNSAFE_SingleFetchRedirectSymbol = router.UNSAFE_SingleFetchRedirectSymbol;
export const UNSAFE_ViewTransitionContext = router.UNSAFE_ViewTransitionContext;
export const UNSAFE_WithComponentProps = router.UNSAFE_WithComponentProps;
export const UNSAFE_WithErrorBoundaryProps = router.UNSAFE_WithErrorBoundaryProps;
export const UNSAFE_WithHydrateFallbackProps = router.UNSAFE_WithHydrateFallbackProps;
export const UNSAFE_createBrowserHistory = router.UNSAFE_createBrowserHistory;
export const UNSAFE_createClientRoutes = router.UNSAFE_createClientRoutes;
export const UNSAFE_createClientRoutesWithHMRRevalidationOptOut = router.UNSAFE_createClientRoutesWithHMRRevalidationOptOut;
export const UNSAFE_createHashHistory = router.UNSAFE_createHashHistory;
export const UNSAFE_createMemoryHistory = router.UNSAFE_createMemoryHistory;
export const UNSAFE_createRouter = router.UNSAFE_createRouter;
export const UNSAFE_decodeViaTurboStream = router.UNSAFE_decodeViaTurboStream;
export const UNSAFE_getHydrationData = router.UNSAFE_getHydrationData;
export const UNSAFE_getPatchRoutesOnNavigationFunction = router.UNSAFE_getPatchRoutesOnNavigationFunction;
export const UNSAFE_getTurboStreamSingleFetchDataStrategy = router.UNSAFE_getTurboStreamSingleFetchDataStrategy;
export const UNSAFE_hydrationRouteProperties = router.UNSAFE_hydrationRouteProperties;
export const UNSAFE_invariant = router.UNSAFE_invariant;
export const UNSAFE_mapRouteProperties = router.UNSAFE_mapRouteProperties;
export const UNSAFE_shouldHydrateRouteLoader = router.UNSAFE_shouldHydrateRouteLoader;
export const UNSAFE_useFogOFWarDiscovery = router.UNSAFE_useFogOFWarDiscovery;
export const UNSAFE_useScrollRestoration = router.UNSAFE_useScrollRestoration;
export const UNSAFE_withComponentProps = router.UNSAFE_withComponentProps;
export const UNSAFE_withErrorBoundaryProps = router.UNSAFE_withErrorBoundaryProps;
export const UNSAFE_withHydrateFallbackProps = router.UNSAFE_withHydrateFallbackProps;
export const createBrowserRouter = router.createBrowserRouter;
export const createContext = router.createContext;
export const createCookie = router.createCookie;
export const createCookieSessionStorage = router.createCookieSessionStorage;
export const createHashRouter = router.createHashRouter;
export const createMemoryRouter = router.createMemoryRouter;
export const createMemorySessionStorage = router.createMemorySessionStorage;
export const createPath = router.createPath;
export const createRequestHandler = router.createRequestHandler;
export const createRoutesFromChildren = router.createRoutesFromChildren;
export const createRoutesFromElements = router.createRoutesFromElements;
export const createRoutesStub = router.createRoutesStub;
export const createSearchParams = router.createSearchParams;
export const createSession = router.createSession;
export const createSessionStorage = router.createSessionStorage;
export const createStaticHandler = router.createStaticHandler;
export const createStaticRouter = router.createStaticRouter;
export const data = router.data;
export const generatePath = router.generatePath;
export const href = router.href;
export const isCookie = router.isCookie;
export const isRouteErrorResponse = router.isRouteErrorResponse;
export const isSession = router.isSession;
export const matchPath = router.matchPath;
export const matchRoutes = router.matchRoutes;
export const parsePath = router.parsePath;
export const redirect = router.redirect;
export const redirectDocument = router.redirectDocument;
export const renderMatches = router.renderMatches;
export const replace = router.replace;
export const resolvePath = router.resolvePath;
export const unstable_HistoryRouter = router.unstable_HistoryRouter;
export const unstable_RSCStaticRouter = router.unstable_RSCStaticRouter;
export const unstable_routeRSCServerRequest = router.unstable_routeRSCServerRequest;
export const unstable_setDevServerHooks = router.unstable_setDevServerHooks;
export const unstable_usePrompt = router.unstable_usePrompt;
export const unstable_useRoute = router.unstable_useRoute;
export const unstable_useRouterState = router.unstable_useRouterState;
export const useActionData = router.useActionData;
export const useAsyncError = router.useAsyncError;
export const useAsyncValue = router.useAsyncValue;
export const useBeforeUnload = router.useBeforeUnload;
export const useBlocker = router.useBlocker;
export const useFetcher = router.useFetcher;
export const useFetchers = router.useFetchers;
export const useFormAction = router.useFormAction;
export const useHref = router.useHref;
export const useInRouterContext = router.useInRouterContext;
export const useLinkClickHandler = router.useLinkClickHandler;
export const useLoaderData = router.useLoaderData;
export const useLocation = router.useLocation;
export const useMatch = router.useMatch;
export const useMatches = router.useMatches;
export const useNavigate = router.useNavigate;
export const useNavigation = router.useNavigation;
export const useNavigationType = router.useNavigationType;
export const useOutlet = router.useOutlet;
export const useOutletContext = router.useOutletContext;
export const useParams = router.useParams;
export const useResolvedPath = router.useResolvedPath;
export const useRevalidator = router.useRevalidator;
export const useRouteError = router.useRouteError;
export const useRouteLoaderData = router.useRouteLoaderData;
export const useRoutes = router.useRoutes;
export const useSearchParams = router.useSearchParams;
export const useSubmit = router.useSubmit;
export const useViewTransitionState = router.useViewTransitionState;
`;

// Stands in for modules a screen may import that this suite never needs: the
// Firebase configuration, messaging and device tokens.
// What the stand-in of src/firebase/auth.js shares with the real module.
const AUTH_RULES_STUB = `export const codeDeliveryUnavailable = (error) => globalThis.__uiHarness.authRules().codeDeliveryUnavailable(error);
export const isAccountRefusal = (error) => globalThis.__uiHarness.authRules().isAccountRefusal(error);
`;

const EMPTY_STUB = [
  'export default {};',
  'export const messagingSupported = () => false;',
  'export const getFirebaseMessagingToken = async () => null;',
  'export const requestNotificationPermission = async () => ({ ok: false });',
  'export const getDeviceTokensForUser = async () => [];',
  'export const saveDeviceToken = async () => {};',
  'export const deleteDeviceTokensForUser = async () => {};',
  '',
].join('\n');


// The app's own Firebase module (src/firebase/auth.js), loaded once its
// rewritten copy has been written: the rules in it that need no Firebase —
// which failures are about the account, when a code could not be mailed, the
// words for the code flow — are handed to the stand-in below as they are, so
// that a screen gets the same answers here as on the site.
let realAuthRules = null;
async function loadRealAuthRules() {
  try {
    const { pathToFileURL } = await import('node:url');
    const { unlink } = await import('node:fs/promises');
    const file = path.join(ownFolderOfTheHarness(), 'real-auth-rules-' + process.pid + '-' + Date.now() + '.mjs');
    await writeRealAuthModule(file);
    realAuthRules = await import(pathToFileURL(file).href);
    await unlink(file).catch(() => {});
  } catch (error) {
    realAuthRules = null;
    if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[harness] the rules of src/firebase/auth.js could not be loaded: ' + String(error && error.message).slice(0, 200) + '\n');
  }
}
function authRules() {
  return (
    realAuthRules || {
      codeDeliveryUnavailable: (error) => error?.code === 'auth/otp-not-configured' || error?.code === 'auth/delivery-failed',
      isAccountRefusal: (error) => ['auth/invalid-email', 'auth/user-not-found', 'auth/operation-not-allowed', 'auth/no-password-credential'].includes(String(error?.code || error?.passwordReset?.code || '')),
    }
  );
}
// Where the stand-ins of the run in progress are written (see createHarness).
let harnessFolder = null;
function ownFolderOfTheHarness() {
  if (!harnessFolder) throw new Error('the harness has no folder for its stand-ins yet');
  return harnessFolder;
}
// The app's own Firebase module, with its imports aimed where this harness
// aims the imports of every screen: no Firebase is loaded, nothing is sent.
async function writeRealAuthModule(file) {
  const { writeFile } = await import('node:fs/promises');
  const source = await readFile(path.join(root, 'src/firebase/auth.js'), 'utf8');
  const fromUtil = (name) => JSON.stringify(path.join(root, 'src', 'utils', name + '.js'));
  const rewritten = source
    .replace(/from ['"]firebase\/auth['"]/, 'from ' + JSON.stringify(fileOfInHarness('empty-stub')))
    .replace(/from ['"]\.\/config['"]/, 'from ' + JSON.stringify(fileOfInHarness('empty-stub')))
    .replace(/from ['"]@capacitor\/core['"]/, 'from ' + JSON.stringify(fileOfInHarness('capacitor-stub')))
    .replace(/from ['"]\.\.\/utils\/([A-Za-z]+)(\.js)?['"]/g, (all, name) => 'from ' + fromUtil(name));
  await writeFile(file, rewritten);
}
function fileOfInHarness(name) {
  return path.join(ownFolderOfTheHarness(), name + '.mjs');
}

// --- Bring the harness up-------------------------------------------------

let installed = false;
let dom = null;

// How many looks at "the moment a screen appears" (`mount({ settle: 0 })`) are
// being taken right now (see `mount`). While one is, React's development
// build is told a renderer is acting, so that it does not report the screen's
// own first update, made outside `act()` on purpose, as a mistake. The look
// lasts until the test has looked, and the flag is put back the moment it has.
let lookingAtInstant = 0;

/** Put the flag React's `act()` sets on or off, if this React build has it. */
function markRendererActing(on) {
  const sharedInternals = require('react').__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
  const rendererActing = sharedInternals?.IsSomeRendererActing;
  if (!rendererActing || typeof rendererActing !== 'object' || !('current' in rendererActing)) return false;
  rendererActing.current = on;
  return true;
}

/**
 * Put a jsdom document on the Node globals. Must run before anything loads
 * React. Node's own ESM wrapper around React reads `NODE_ENV` from the command
 * line, not from `process.env` set later, so the process that runs the checks
 * is started with it in its environment (`NODE_ENV=development node …`, or the
 * runner in `developmentEnvironment()`, which starts the suite again with it).
 * This refuses to go on rather than run the checks against a React without
 * `act()` or with the wrong build.
 */
export function installDomGlobals() {
  if (installed) return;
  if (process.env.NODE_ENV !== 'development') {
    throw new Error('The UI harness must run with NODE_ENV=development (start it through runSuiteInChild, or `NODE_ENV=development node scripts/ui-harness.mjs --run-suite <file>`).');
  }
  // 1. A document on the Node globals, before React is ever loaded.
  const quietConsole = new VirtualConsole();
  dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
    virtualConsole: quietConsole,
  });
  // What the document's own console is told is passed on to the console of
  // this process. React prints a screen that threw only there, and a message
  // that is swallowed would leave a screen that fell over looking like an
  // empty page. (The line about an update outside act() is still left out by
  // the console handler below, as it always was.)
  // (The exception the harness itself throws to end a render that has gone back,
  // see `STALE_RENDER`, is not an error: it is kept from the output as before.)
  quietConsole.on('jsdomError', (error) => {
    consoleOfProcess.error(String(error?.stack || error));
  });
  quietConsole.on('error', (...args) => {
    if (args.some((arg) => typeof arg === 'string' && /Attempted to synchronously unmount|flushSync was called from inside a lifecycle method/.test(arg))) return;
    consoleOfProcess.error(...args);
  });
  const { window } = dom;
  // React's development build reports a state update made outside `act()` by
  // printing "Warning: An update to … inside a test was not wrapped in act(…)".
  // Screens here are always driven through `act()`, with one exception: the look
  // at the moment a screen appears (`mount({ settle: 0 })`), which is outside
  // `act()` on purpose. During such a look that one report is left out, so that
  // a run's output stays what it is meant to be — the list of checks. (Only
  // that report, only during the look; every other warning is printed.)
  const plainError = console.error.bind(console);
  console.error = (...args) => {
    if (lookingAtInstant > 0 && typeof args[0] === 'string' && args[0].startsWith('Warning: An update to')) return;
    plainError(...args);
  };
  // Node's own timers, taken before anything below replaces them.
  window.matchMedia ||= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  window.Element.prototype.scrollTo = function scrollTo() {};
  window.Element.prototype.scrollIntoView ||= function scrollIntoView() {};
  const globals = {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    HTMLInputElement: window.HTMLInputElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    HTMLSelectElement: window.HTMLSelectElement,
    HTMLFormElement: window.HTMLFormElement,
    Node: window.Node,
    Element: window.Element,
    Event: window.Event,
    MouseEvent: window.MouseEvent,
    CustomEvent: window.CustomEvent,
    KeyboardEvent: window.KeyboardEvent,
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
    history: window.history,
    getComputedStyle: window.getComputedStyle,
    requestAnimationFrame: (callback) => window.setTimeout(() => callback(Date.now()), 16),
    cancelAnimationFrame: (id) => clearTimeout(id),
    // The timers a screen starts are noted, so that taking the screen down can
    // take them down too: a wait counted in seconds on one screen must not
    // keep the process alive, or fire on the next screen, after its check.
    setTimeout: (callback, delay, ...args) => {
      let id;
      id = nodeSetTimeout(
        (...fired) => {
          timerIds.delete(id);
          callback(...fired);
        },
        delay,
        ...args,
      );
      timerIds.add(id);
      return id;
    },
    clearTimeout: (id) => {
      timerIds.delete(id);
      nodeClearTimeout(id);
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { value: true, configurable: true, writable: true });
  installed = true;
}

export async function createHarness(options = {}) {
  installDomGlobals();

  const { mkdir, writeFile, rm, readFile } = await import('node:fs/promises');
  // The stand-ins are written into the operating system's temporary folder and
  // removed again by `close()`; nothing is written into the repository.
  const ownScratch = !options.scratchDir;
  const ownFolder = options.scratchDir || path.join((await import('node:os')).tmpdir(), `seedwel-ui-harness-${process.pid}`);
  await mkdir(ownFolder, { recursive: true });
  // The stand-ins live outside the project, so each one is handed the absolute
  // file of the package it stands for — they resolve from the repository root,
  // where node_modules is.
  const files = {};
  // Screens of the app a check has asked to have recorded, never drawn, and
  // the ones the app has asked for since they were last cleared.
  const recordedScreens = [];
  const screensAskedFor = [];
  const screensArrived = new Set();
  const fileOf = (name) => files[name] || path.join(ownFolder, `${name}.mjs`);
  const add = (name, specifier, source) => {
    files[name] = path.join(ownFolder, `${name}.mjs`);
    return writeFile(
      files[name],
      source
        .replaceAll('@MODULE@', JSON.stringify(specifier ? require.resolve(specifier) : ''))
        .replaceAll('@SRC@', path.join(root, '') + '/')
        .replaceAll('@AUTH_RULES@', files['auth-rules'] || path.join(ownFolder, 'auth-rules.mjs')),
    );
  };
  // First: the file through which the stand-in of src/firebase/auth.js is
  // given the rules of the real module (see `loadRealAuthRules`).
  await add('auth-rules', null, AUTH_RULES_STUB);
  await add('capacitor-stub', null, 'export const Capacitor = { isNativePlatform: () => false };');
  harnessFolder = ownFolder;
  await loadRealAuthRules();
  await Promise.all([
    add('auth-stub', null, AUTH_STUB),
    add('firestore-stub', null, FIRESTORE_STUB),
    add('context-stub', null, CONTEXT_STUB),
    add('empty-stub', null, EMPTY_STUB),
    add('router-stub', 'react-router-dom', ROUTER_STUB),
    ...Object.entries(REACT_WRAPPERS).map(([name, [specifier, source]]) => add(name, specifier, source)),
  ]);

  // 3. The project's own Vite server, so JSX and imports resolve as they ship.
  // It is made further down, once everything the stand-in modules read when
  // they are first imported is in place (globalThis.__uiHarness): the server
  // may load a module the moment it is created, so it must not exist before
  // they are. `load` is how the rest of this harness asks it for a module.
  let server = null;
  const load = (id) => server.ssrLoadModule(id);
  const serverConfig = {
    root,
    // No sockets and no file watching: nothing here should outlive the test.
    server: { middlewareMode: true, hmr: false, watch: null, ws: false, preTransformRequests: false },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'error',
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true' },
    esbuild: { jsxDev: false },
    // A check names a screen of the app it wants recorded instead of drawn
    // by writing 'harness:<the screen's path below src/>' where the router
    // would be given that screen (see `recordedScreen`): the module of that
    // name is served from here.
    plugins: [
      {
        name: 'recorded-screens',
        resolveId(id) {
          if (!id.startsWith('harness:')) return null;
          return path.join(ownFolder, `recorded-${id.slice('harness:'.length).replace(/[^A-Za-z0-9]+/g, '-')}.mjs`);
        },
        load(id) {
          const wanted = /^recorded-(.*)\.mjs$/.exec(path.basename(id));
          if (!wanted || path.dirname(id) !== ownFolder || !path.basename(id).startsWith('recorded-')) return null;
          const screen = (recordedScreens.find((entry) => entry.file === id) || { screen: '' }).screen;
          return [
            "const harness = globalThis.__uiHarness;",
            "export default function RecordedInsteadOfDrawing() {",
            "  if (harness && harness.noteScreenAskedFor) harness.noteScreenAskedFor(" + JSON.stringify(screen) + ");",
            "  return null;",
            "}",
          ].join('\n');
        },
      },
    ],
    resolve: {
      alias: [
        { find: /^.*\/firebase\/auth(\.js)?$/, replacement: fileOf('auth-stub') },
        { find: /^.*\/firebase\/firestore(\.js)?$/, replacement: fileOf('firestore-stub') },
        { find: /^.*\/services\/(userService|notificationService|businessService)(\.js)?$/, replacement: fileOf('firestore-stub') },
        { find: /^.*\/contexts\/(AuthContext|ToastContext)(\.jsx?)?$/, replacement: fileOf('context-stub') },
        // A screen this suite never drives must not drag the real Firebase SDK
        // into the process through a side import.
        { find: /^.*\/firebase\/(config|messaging)(\.js)?$/, replacement: fileOf('empty-stub') },
        { find: /^.*\/services\/deviceTokenService(\.js)?$/, replacement: fileOf('empty-stub') },
        { find: /^react$/, replacement: fileOf('react') },
        { find: /^react\/(jsx-runtime|jsx-dev-runtime)$/, replacement: fileOf('react-jsx') },
        { find: /^react-dom$/, replacement: fileOf('react-dom') },
        { find: /^react-dom\/client$/, replacement: fileOf('react-dom-client') },
        { find: /^react-router-dom$/, replacement: fileOf('router-stub') },
      ],
    },
    ssr: { noExternal: [/firebase/, /\/src\//, /\/scripts\//] },
  };

  const React = require('react');
  const { createRoot } = require('react-dom/client');
  const { act } = require('react');
  const router = require('react-router-dom');
  const h = React.createElement;
  // Whether React is drawing the page itself right now, as opposed to drawing
  // a screen in a worker's render. A worker's render puts its dispatcher back
  // when it has finished; the page's own drawing keeps its dispatcher in
  // place. The page's dispatcher is noted here, once, the first time React
  // takes the page in hand (the harness has not mounted anything before that).
  const reactInternals = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
  let dispatcherOfThePage = null;
  const noted = { current: null };
  Object.defineProperty(reactInternals.ReactCurrentDispatcher, 'current', {
    configurable: true,
    get() {
      return noted.current;
    },
    set(next) {
      noted.current = next;
      if (dispatcherOfThePage === null && next) dispatcherOfThePage = next;
    },
  });
  function drawingThePage() {
    const now = reactInternals.ReactCurrentDispatcher.current;
    return dispatcherOfThePage === null ? false : now === dispatcherOfThePage || now === null;
  }

  const AuthContext = React.createContext({ user: null, profile: null, loading: true });
  const ToastContext = React.createContext({ showToast: () => {} });
  const toastsShown = [];
  function ToastProvider() {
    // The app renders its toasts into a live region; here they are recorded,
    // so a test can prove that a failure was *not* reduced to a toast.
    return h('div', { className: 'toast-stack' });
  }
  // Whether a screen is on display. A request that is answered after its
  // screen has been taken down is answered to nobody (see `run`).
  const onDisplay = { count: 0 };
  // Every `navigate` a screen makes, in order — read by a check that mounts
  // more than one screen, and so cannot tell from the router alone which of
  // them asked to be taken where (see `navigations`).
  const navigationsMade = [];
  // The stand-in modules (Firebase Auth, Firestore, the contexts) read these
  // when they are first imported — which can be the moment the server above
  // is created. So they are put in place first, and the server is created
  // only after them.
  globalThis.__uiHarness = {
    stub,
    auth,
    authRules,
    React,
    noteScreenAskedFor: (screen) => {
      screensAskedFor.push(screen);
    },
    noteNavigation: (to) => {
      navigationsMade.push(String(typeof to === 'string' ? to : JSON.stringify(to)));
    },
    deliverAt,
    answerTime,
    wait,
    codeError,
    isMounted: () => onDisplay.count > 0,
    AuthContext,
    ToastContext,
    ToastProvider,
    useAuth: () => React.useContext(AuthContext),
    useToast: () => React.useContext(ToastContext),
  };
  const { createServer } = await import('vite');
  server = await createServer(serverConfig);
  // Every way into this harness's React goes through here, and nothing else
  // draws a screen: a render that begins inside it ends inside it. So "is
  // React drawing right now" is simply "are we inside this" — true while a
  // screen is mounted, drawn, pressed or typed into, and false in a node
  // timer, which is where a router does what a screen asked of it after the
  // screen had already gone (a redirect, Navigate, or a link pressed).
  //
  // Nothing of such a leftover may be drawn, so whatever asks React for the
  // route from there is ended on the spot (see the stand-in router above, and
  // `EndIfGoneBack` below): the throw is caught here, where it began, and is
  // never reported as an error. What was drawn before it began stays.
  const STALE_RENDER = Object.freeze({ staleRender: true });
  let insideHarness = 0;
  async function drawing(fn) {
    insideHarness += 1;
    try {
      return await fn();
    } catch (error) {
      if (error !== STALE_RENDER) throw error;
      return undefined;
    } finally {
      insideHarness -= 1;
    }
  }
  function renderingOutsideReact() {
    return insideHarness <= 0;
  }
  // Catches, inside the tree, the end of a render that has gone back because
  // it began outside React (see above), so that React is never told of it.
  class EndIfGoneBack extends React.Component {
    constructor(props) {
      super(props);
      this.state = { goneBack: false };
    }
    static getDerivedStateFromError(error) {
      return error === STALE_RENDER ? { goneBack: true } : null;
    }
    componentDidCatch(error) {
      if (error !== STALE_RENDER) throw error;
    }
    render() {
      return this.state.goneBack ? null : this.props.children;
    }
  }

  // The real page is what was mounted last. A second mount of the same element
  // (to look at the screen in another state) puts the first one back afterwards.
  let page = null;
  let pageHost = null;
  let spareHost = null;
  // The route is read from the router's own history, which the router in the
  // mounted tree uses: the tree is drawn in parts, and a component that is
  // drawn late (the route that has just arrived) can run before a note that
  // is drawn earlier. The history has the answer the moment the router has
  // been told, so it cannot be a drawing behind.
  // The route the mounted screen's router is at: as the tree last drew it, or
  // — in the same instant a navigation was carried out, before anything has
  // been drawn — as the router's own history has it. `drawnRoute` is the last
  // route any screen read from the router while it was drawn.
  let historyInUse = null;
  // The tree that is on display, and the props it was drawn with (see `mount`
  // and `signedInAs`): a check can change who is signed in without mounting
  // anything anew.
  let treeOnDisplay = null;
  let propsOnDisplay = null;
  let drawnRoute = null;
  // Which screen is being drawn right now (see the stand-in router above).
  // A screen is noted from the moment it first reads the route, and is the
  // one being drawn until that reading has returned. `shownScreen` is the
  // screen whose drawing was the last one to read the route.
  let screenBeingDrawnNow = null;
  let shownScreen = null;
  function inRendering(owner, fn) {
    const before = screenBeingDrawnNow;
    screenBeingDrawnNow = owner;
    try {
      return fn();
    } finally {
      screenBeingDrawnNow = before;
    }
  }
  function screenBeingDrawn() {
    return screenBeingDrawnNow;
  }
  function noteDrawnRoute(location, owner) {
    if (!location) return;
    drawnRoute = { pathname: location.pathname, search: location.search, hash: location.hash };
    if (owner && owner === screenBeingDrawnNow) shownScreen = owner;
  }
  function lastDrawnRoute() {
    return drawnRoute ? { ...drawnRoute } : null;
  }
  function routeNow() {
    // The route the router's own history is at. That history is the one the
    // router in the mounted tree is built on (see `mount`), so this is never
    // a drawing behind.
    try {
      const entry = historyInUse && historyInUse.location;
      return entry ? { pathname: entry.pathname, search: entry.search, hash: entry.hash } : null;
    } catch {
      return null;
    }
  }

  // The address bar follows the router. `writeAddress` puts a route into the
  // test document's `location` without adding a history entry, as the browser
  // shows the new address after a client-side navigation.
  function writeAddress(pathname, search = '', hash = '') {
    try {
      const next = `${pathname || '/'}${search || ''}${hash || ''}`;
      if (window.location.pathname + window.location.search + window.location.hash !== next) {
        if (process.env.UI_HARNESS_TRACE_ADDRESS) {
          process.stderr.write('[address] ' + window.location.pathname + window.location.search + ' -> ' + next + '\n' + new Error().stack.split('\n').slice(2, 7).join('\n') + '\n');
        }
        window.history.replaceState(window.history.state, '', next);
      }
    } catch {
      // An address this document cannot show leaves the bar as it was; the
      // router's own location is what the checks read.
    }
  }
  // Called by the stand-in router each time a screen reads the router's
  // location, and right after a screen has navigated: the bar shows the route
  // the router is at, at once, as a browser shows it on the next tick.
  let navigating = false;
  let drawnWhileNavigating = false;
  // Called by the stand-in router each time it makes a history.
  function makeHistory(initialEntries) {
    const history = createMemoryHistory({ initialEntries: Array.isArray(initialEntries) && initialEntries.length ? initialEntries : ['/'] });
    historyInUse = history;
    if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[makeHistory] ' + JSON.stringify(initialEntries) + '\n' + new Error().stack.split('\n').slice(2, 6).join('\n') + '\n');
    return history;
  }
  // Called by the stand-in router each time a screen reads the router's
  // location. While a navigation is being carried out, the first drawing of
  // the page that follows it is where the new route is first known — and
  // that is the moment the bar shows it.
  function followRouter(location) {
    if (!navigating || !location || !drawingThePage()) return;
    drawnWhileNavigating = true;
    if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[followRouter] ' + location.pathname + location.search + '\n');
    writeAddress(location.pathname, location.search, location.hash);
  }
  function sameRoute(a, b) {
    return Boolean(a && b && a.pathname === b.pathname && (a.search || '') === (b.search || '') && (a.hash || '') === (b.hash || ''));
  }
  async function followNavigation(navigate, owner) {
    const routeWhereAsked = (owner && owner.route) || null;
    // Before anything is carried out: if the screen that asks was drawn from
    // a route the bar does not show yet, the bar is brought there first —
    // exactly as a browser's address bar follows the router on the next tick.
    const before = routeWhereAsked || routeNow();
    if (before) writeAddress(before.pathname, before.search, before.hash);
    navigating = true;
    drawnWhileNavigating = false;
    if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[navigate stack] ' + new Error().stack.split('\n').slice(2, 16).join('\n') + '\n');
    try {
      if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[navigate] begin, bar ' + window.location.pathname + window.location.search + '\n');
      const answer = navigate();
      const now = routeNow() || null;
      if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[navigate] after call, route ' + (now ? now.pathname + now.search : null) + '\n');
      // If the router has been told something new, the bar shows it at once.
      // If it has not been told yet, the note of the route is drawn in a
      // moment, and `followRouter` writes the bar in that same drawing.
      if (now && (!before || now.pathname !== before.pathname || now.search !== before.search || now.hash !== before.hash)) {
        writeAddress(now.pathname, now.search, now.hash);
      }
      return answer;
    } finally {
      // The router has been told; React draws the screen that was asked for
      // next, and says so here (see `followRouter`). When that has had its
      // turn and nothing was drawn, the route leads to nothing this harness
      // can show — a screen that is not part of what was mounted here, such
      // as the home screen after a visitor was sent away from the log-in
      // form. A browser would show that screen; here the router is put back
      // to the screen that is on display, and the bar with it, so that a
      // check can see what was asked for (the form is gone, the route the
      // check was at is not) and go on. Before this, the harness drew the
      // same redirect for ever and never came back.
      const asked = routeNow() || null;
      if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[navigate] in finally: before ' + (before ? before.pathname + before.search : null) + ' asked ' + (asked ? asked.pathname + asked.search : null) + ' drawnWhileNavigating=' + drawnWhileNavigating + ' history=' + Boolean(historyInUse) + ' hloc=' + (historyInUse && historyInUse.location ? historyInUse.location.pathname + historyInUse.location.search : null) + ' notes=' + (notedRoute ? notedRoute.pathname + notedRoute.search : null) + ' drawn=' + (drawnRoute ? drawnRoute.pathname + drawnRoute.search : null) + '\n');
      if (before && asked && !sameRoute(before, asked)) {
        await wait(30);
        const nowShown = routeNow();
        if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[navigate] after wait: drawnWhileNavigating=' + drawnWhileNavigating + ' nowShown ' + (nowShown ? nowShown.pathname + nowShown.search : null) + ' history=' + Boolean(historyInUse) + ' replace=' + Boolean(historyInUse && typeof historyInUse.replace === 'function') + '\n');
        if (!drawnWhileNavigating && sameRoute(nowShown, asked) && historyInUse && typeof historyInUse.replace === 'function') {
          historyInUse.replace(`${before.pathname}${before.search || ''}${before.hash || ''}`);
          writeAddress(before.pathname, before.search, before.hash);
          if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[navigate] put back to ' + before.pathname + before.search + '\n');
        }
      }
      navigating = false;
    }
  }
  // The element a screen is drawn into, the React root that draws it, and
  // the route its router is at, as it last told us.
  let host = null;
  let reactRoot = null;

  const LAST_SETTLE_MS = 20;
  // How long a screen is given to finish starting up once it has been mounted.
  const MOUNT_SETTLE_MS = 25;

  // What the stand-ins in the document need besides what they were given
  // above — the address bar that follows the router, the way a leftover
  // render is ended, and what Firebase says about a reset code.
  Object.assign(globalThis.__uiHarness, {
    followRouter,
    followNavigation,
    makeHistory,
    noteDrawnRoute,
    lastDrawnRoute,
    inRendering,
    screenBeingDrawn,
    trace: () => Boolean(process.env.UI_HARNESS_TRACE_ADDRESS),
    drawingThePage,
    isRenderingOutsideReact: renderingOutsideReact,
    STALE_RENDER,
    answerForCode,
    defaultAccountEmail: DEFAULT_ACCOUNT.email,
  });

  /**
   * Mount a screen the way the app does.
   *
   * @param {object} input
   * @param {object} input.element        React element under test
   * @param {string} [input.url]          address bar / first history entry
   * @param {object|null} [input.user]    signed-in Firebase user, or null
   * @param {object|null} [input.profile] profile document (null = could not be read)
   * @param {boolean} [input.loading]     the auth state is still being read
   * @param {number} [input.settle]        milliseconds the screen is given to
   *        finish starting up before this returns. 0 looks at it the moment it
   *        has been drawn, for a screen that is expected to start slowly.
   */
  // A screen that throws while it is drawn is reported here by the harness
  // itself. React prints a thrown error only from its own console handling,
  // and the document this harness puts in place has no console for it to
  // print to — so a screen that fell over would otherwise be on the test
  // only as an empty page. (Read through the original console of the process,
  // which nothing in the document replaces.)
const ANSWER_NOT_BEFORE_MS = 4;
let lookedAtInstant = 0;
function answerTime() {
  return Math.max(Date.now() + 2, lookedAtInstant + ANSWER_NOT_BEFORE_MS);
}
  async function mount({ element, url = '/', user = null, profile = null, loading = false, settle: mountSettle = MOUNT_SETTLE_MS }) {
    // The screen is taken down first — and with it the timers it started
    // (clear). A request the previous screen made and that was still on its
    // way when it was taken down must not keep the next screen's Firebase
    // waiting: its answer is dropped here, as a screen that has left drops it.
    await clear();
    watchDraw();
    dom.reconfigure({ url: `http://localhost${url}` });
    if (!page) {
      page = { element, url, user, profile, loading };
      pageHost = window.document.createElement('div');
      window.document.body.appendChild(pageHost);
      host = pageHost;
      auth.currentUser = user;
      // The app's own way of asking for one of its screens (see
      // `recordedScreen` and the stand-in router's `lazy`) is put in place for
      // as long as this page is on display, and taken away with the page.
      if (!realLazyOfRouter && typeof router.lazy === 'function') {
        realLazyOfRouter = router.lazy;
        router.lazy = lazyWithRecordedScreens;
      } else if (!realLazyOfRouter) {
        // (Never met: the router is always given one, just above. Should it
        // ever be missing, a recorded screen is still noted when it is drawn.)
      }
    } else {
      // An overlay: the real page stays mounted underneath, exactly as in a
      // browser, and is revealed again by `unmount()`.
      spareHost ||= window.document.createElement('div');
      spareHost.textContent = '';
      if (!spareHost.parentNode) window.document.body.appendChild(spareHost);
      host = spareHost;
    }
    if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[mount] drawing with ' + (mountSettle > 0 ? 'act()' : 'flushSync') + ', router component: ' + (typeof router.MemoryRouter) + '\n');
    reactRoot = createRoot(host);
    if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[createRoot] host attached=' + Boolean(host && host.isConnected) + '\n');
    const authValue = {
      user,
      profile,
      loading,
      profileError: null,
      businesses: [],
      refreshProfile: async () => {
        stub.calls.push({ name: 'refreshProfile', args: [] });
        return profile;
      },
      refreshBusinesses: async () => {},
      lowDataMode: false,
    };
    const toast = {
      showToast: (message, kind = 'info') => {
        const entry = { message: String(message), kind, type: kind };
        toastsShown.push(entry);
        stub.toasts.push(entry);
      },
    };
    // The address bar begins where the router begins — here, before the
    // screen is drawn. Until the bar is written only once, the way a browser
    // writes it, and never from inside a screen's own drawing: a screen must
    // find the bar where the router is, in the first drawing as in every one
    // after it.
    writeAddress(url);
    // The history the tree's router is built on is made here and kept: the
    // route the router is at can then be read at any moment, in the same
    // instant a navigation is carried out as well, when nothing has been
    // drawn yet.
    historyInUse = createMemoryHistory({ initialEntries: [url] });
    historyInUse.listen(() => {
      if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[history] now ' + historyInUse.location.pathname + historyInUse.location.search + '\n');
    });
    const drawnWith = () =>
      h(
        EndIfGoneBack,
        null,
        h(
          router.Router,
          { location: historyInUse.location, navigator: historyInUse },
          h(AuthContext.Provider, { value: authValue }, h(ToastContext.Provider, { value: toast }, element, h(ToastProvider, null))),
        ),
      );
    const tree = drawnWith();
    treeOnDisplay = drawnWith;
    propsOnDisplay = authValue;
    let drawnOutsideAct = false;
    drawFailure = null;
    if (mountSettle > 0) {
      await drawing(() =>
        act(async () => {
          if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[act] about to render\n');
          reactRoot.render(tree);
          if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[act] render called, children=' + host.childNodes.length + '\n');
        }),
      );
      if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[act] act() returned, children=' + host.childNodes.length + '\n');
      onDisplay.count += 1;
    } else {
      // Looked at the moment it appears: whatever the screen asked for as it
      // appeared is still on its way — in a browser for as long as the network
      // takes. Waiting a few milliseconds does not imitate that: in this
      // harness the answer to a request made as a screen appears has been seen
      // to arrive inside `act()` itself, before `mount()` returns, so the
      // screen was never seen in the moment a visitor sees it first. So the
      // screen is drawn without `act()` — synchronously and on its own
      // (`flushSync`), which runs the screen's effects and so its first
      // request, and returns the moment the screen is drawn. This is done by
      // hand, in the order `act()` itself would do it:
      //
      //   1. the look begins (see `markRendererActing`), and the screen counts
      //      as on display from before it is drawn — a request is answered to
      //      a screen that is on display;
      //   2. the screen is drawn;
      //   3. the render is finished the way `act()` finishes it — every
      //      renderer's work flushed, in its own `act()`;
      //   4. a screen asks Firebase in an effect, and some of that happens a
      //      turn of promises after the screen is drawn — more than one on a
      //      machine that is busy: a few turns of Node's own timers (which the
      //      document's replacements cannot touch) let the request go out, and
      //      let any answer that was not held back be drawn, so that the caller
      //      never reads the screen in the middle of its own drawing;
      //   5. only now is the look held where it is. From here on an answer is
      //      due a few milliseconds later at the earliest (see `answerTime`),
      //      so the caller has the screen as drawn, with its request on its
      //      way, for at least that long, and no answer can arrive before the
      //      caller has looked. (The look was announced in step 1 too: if an
      //      answer did come earlier than this line, the caller would see it,
      //      not wait for it.)
      drawnOutsideAct = true;
      if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[instant look] begins, text before drawing ' + JSON.stringify(window.document.body.textContent.slice(0, 30)) + '\n');
      lookingAtInstant += 1;
      markRendererActing(true);
      lookedAtInstant = Date.now();
      onDisplay.count += 1;
      try {
        const { flushSync } = require('react-dom');
        await drawing(async () => {
          flushSync(() => {
            reactRoot.render(tree);
          });
          if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[flushSync] done, children=' + host.childNodes.length + '\n');
          const sharedInternals = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
          if (sharedInternals?.actQueue) {
            await sharedInternals.actQueue(async () => {});
          } else {
            await act(async () => {});
          }
          if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[instant look] drawn: text ' + JSON.stringify(window.document.body.textContent.slice(0, 40)) + ' history=' + Boolean(historyInUse) + '\n');
        });
        markRendererActing(true);
        for (let turn = 0; turn < 4; turn += 1) await wait(0);
        lookedAtInstant = Date.now();
      } catch (error) {
        // A screen that could not be drawn is not on display either.
        onDisplay.count = Math.max(0, onDisplay.count - 1);
        if (drawFailure) consoleOfProcess.error('A screen threw while it was drawn:\n' + String(drawFailure?.stack || drawFailure));
        if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[instant look] failed: ' + (error && error.stack) + '\n');
        throw error;
      }
    }
    if (!drawnOutsideAct) await settle(mountSettle);
    // The screen fell over after it was drawn — in an effect, or when its
    // first answer arrived. Said here, once, with what was thrown.
    if (drawFailure) {
      const failed = drawFailure;
      drawFailure = null;
      consoleOfProcess.error('A screen threw after it was drawn:\n' + String(failed?.stack || failed));
    }
    if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[mount] done: auth-card=' + Boolean(window.document.querySelector('.auth-card')) + ' history=' + Boolean(historyInUse) + ' text=' + JSON.stringify(window.document.body.textContent.slice(0, 40)) + '\n');
  }

  /**
   * The look at "the moment the screen appeared" is over — the test has looked,
   * or is about to press something. React is told so again from here on. (This
   * is what any use of `act()` does itself; it is done here too so that the flag
   * is never left on after a look.)
   */
  function endInstantLook() {
    if (lookingAtInstant === 0) return;
    lookingAtInstant = 0;
    markRendererActing(false);
  }

  /**
   * Take down the overlay if there is one, or the page itself. The document is
   * empty afterwards unless the real page is revealed from under an overlay.
   */
  async function unmount() {
    endInstantLook();
    if (reactRoot || page) onDisplay.count = Math.max(0, onDisplay.count - 1);
    if (reactRoot) {
      const rootToClose = reactRoot;
      const closingHost = host;
      reactRoot = null;
      await drawing(() =>
        act(async () => {
          rootToClose.unmount();
        }),
      );
      if (closingHost && closingHost !== pageHost) closingHost.remove();
      if (closingHost !== pageHost) {
        host = pageHost;
        return;
      }
    }
    if (pageHost) {
      pageHost.remove();
      pageHost = null;
    }
    if (spareHost) {
      spareHost.remove();
      spareHost = null;
    }
    if (page) onDisplay.count = Math.max(0, onDisplay.count - 1);
    page = null;
    host = null;
    // With the page goes the app's way of asking for a screen that was put in
    // place for it: whatever is drawn from here on gets the router's own.
    if (realLazyOfRouter) {
      router.lazy = realLazyOfRouter;
      realLazyOfRouter = null;
    }
  }

  /** Remove everything that is mounted, page and overlays. */
  async function clearAll() {
    await unmount();
    if (reactRoot || page) await unmount();
  }

  // A check that did not finish must not leave the screen's timers (a wait
  // counted in seconds, a bound on a read) running into the next check.
  async function clear() {
    // The page on display, if any, is taken down, and its timers with it —
    // this happens first, whatever else is mounted over it.
    if (page) await unmount();
    const timers = [...timerIds];
    timerIds.clear();
    await unmount();
    for (const id of timers) clearTimeout(id);
  }

  // --- Reading the screen ----------------------------------------------------

  const scope = () => {
    if (!host) throw new Error('nothing is mounted');
    return host;
  };
  /**
   * Give the screen time to finish what it started — a link from an email is
   * checked with Firebase first, and the form appears after.
   */
  async function until(ready, what, { timeout = 6000, step = 10 } = {}) {
    const started = Date.now();
    for (;;) {
      const found = ready();
      if (found) return found;
      if (Date.now() - started >= timeout) throw new Error(`${typeof what === 'function' ? what() : what}. ${shown()}`);
      await settle(step);
    }
  }

  /** Everything a person can read, whitespace collapsed. */
  const text = () => scope().textContent.replace(/\s+/g, ' ').trim();
  const squash = (node) => node.textContent.replace(/\s+/g, ' ').trim();
  const buttons = () => [...scope().querySelectorAll('button')].map(squash);
  const links = () => [...scope().querySelectorAll('a')].map((a) => ({ label: squash(a), href: a.getAttribute('href') }));
  const statusText = () => [...scope().querySelectorAll('[role="status"]')].map(squash).join(' ');
  const alerts = () => [...scope().querySelectorAll('[role="alert"]')].map(squash);
  /** The live alert region(s) as one string, or ''. */
  const alert = () => alerts().join(' ');
  const findButton = (label) => [...scope().querySelectorAll('button')].find((button) => squash(button).includes(label)) || null;
  const findLink = (label) => [...scope().querySelectorAll('a')].find((a) => squash(a).includes(label)) || null;
  // A field on the screen. `{ optional: true }` answers null when it is not
  // there, for a check that looks for one without insisting on it; every other
  // look says what was on the screen instead.
  const input = (selector, { optional = false } = {}) => {
    const found = scope().querySelector(selector);
    if (!found && !optional) throw new Error(`no input ${selector} on screen: ${text().slice(0, 200)}`);
    return found;
  };
  const has = (needle) => text().includes(needle);
  /** What is on the screen right now, for a message that explains a failed check. */
  const shown = () => `On screen: "${text().slice(0, 260)}" (buttons: ${JSON.stringify(buttons())})`;

  /** Call a recorded answer. An answer that throws synchronously is a rejection, as from a real call. */
  async function answer(name, args, fallback) {
    stub.calls.push({ name, args });
    const decide = stub.behaviour[name];
    if (typeof decide !== 'function') return fallback;
    return decide(...args);
  }
  const failed = (message) => async () => {
    throw new Error(message);
  };

  // --- Using the screen ------------------------------------------------------

  // One click is one dispatch, delivered the way a browser delivers it. The
  // handler has run to its first real wait when this returns, so a test can look
  // at the screen *during* a request (a disabled button, "Sending…") before it
  // looks at the outcome.
  /** Let pending promises, effects and timers run. */
  async function settle(ms = 0) {
    endInstantLook();
    if (process.env.UI_HARNESS_TRACE_ADDRESS) {
      const guard = setTimeout(() => {
        process.stderr.write(`[settle(${ms}) has not returned after 4 s]\n${new Error().stack.split('\n').slice(2, 9).join('\n')}\n`);
      }, 4000);
      await drawing(() =>
        act(async () => {
          await new Promise((resolve) => setTimeout(resolve, ms));
        }),
      );
      clearTimeout(guard);
      return;
    }
    await drawing(() =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, ms));
      }),
    );
  }

  async function dispatch(target, event) {
    endInstantLook();
    await drawing(() =>
      act(async () => {
        target.dispatchEvent(event);
      }),
    );
    // A screen that was asked for by this (the app loads each screen when it
    // is first asked for) takes a moment to arrive: it is waited for here, as
    // a browser shows it once it has arrived, and then its own effects have run.
    for (let turn = 0; turn < 50 && pendingScreens().length; turn += 1) {
      await wait(4);
      await drawing(() => act(async () => {}));
    }
    if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[dispatch] ' + event.type + ' on ' + (target && target.tagName) + ' "' + String(target && target.textContent).slice(0, 30) + '" | screens still loading: ' + JSON.stringify(pendingScreens()) + ' | asked for: ' + JSON.stringify(screensAskedFor) + ' | nav: ' + JSON.stringify(navigationsMade) + '\n');
  }

  /**
   * Press a control the way a person does — one click. When the press starts a
   * request, this returns once it has been answered and the screen has shown
   * the outcome. With `force`, a disabled control is "pressed" too, to prove
   * that it does nothing — and, as in a browser, a disabled control receives
   * no click event at all. A check that holds a request open uses `tap` and
   * looks at the screen while the request is in flight.
   */
  async function click(elementOrLabel, { force = false } = {}) {
    const target = typeof elementOrLabel === 'string' ? findButton(elementOrLabel) || findLink(elementOrLabel) : elementOrLabel;
    if (!target) throw new Error(`no control "${elementOrLabel}" on screen. Buttons: ${JSON.stringify(buttons())}; links: ${JSON.stringify(links())}. ${shown()}`);
    if (target.disabled && !force) throw new Error(`"${squash(target)}" is disabled. ${shown()}`);
    if (target.disabled) return;
    await dispatch(target, new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    // A press can lead to a screen that is only now being loaded (the app
    // loads each screen when it is first asked for): it is given its moment
    // to arrive, and then the screen has shown the outcome.
    if (pendingScreens().length) await settle(LAST_SETTLE_MS);
    // By now the request the tap started has been answered and the screen has
    // shown the outcome.
    if (!stub.calls.some((call) => call.pending)) await settle(LAST_SETTLE_MS);
  }

  /**
   * Open an address of the app the way a link inside the app does: the router
   * is told the new address, and draws what belongs there — the screen that is
   * on display is not mounted again. Answers false when there is nothing on
   * display to move from.
   */
  /**
   * Change who is signed in on the device, the way Firebase tells a screen so
   * after a sign-in or a sign-out: the same screen, on display, is drawn again
   * with the new session — nothing is mounted anew.
   */
  async function signedInAs(user, profile = null) {
    auth.currentUser = user;
    if (!reactRoot || !treeOnDisplay || !propsOnDisplay) return false;
    propsOnDisplay.user = user;
    propsOnDisplay.profile = profile;
    const tree = treeOnDisplay();
    await drawing(() =>
      act(async () => {
        reactRoot.render(tree);
      }),
    );
    await settle(LAST_SETTLE_MS);
    return true;
  }

  async function goTo(url, { replace = false } = {}) {
    if (!reactRoot || !historyInUse) return false;
    await drawing(() =>
      act(async () => {
        if (replace) historyInUse.replace(url);
        else historyInUse.push(url);
      }),
    );
    await settle(LAST_SETTLE_MS);
    return true;
  }

  /** Like `click`, but returns the moment the handler reaches its first real wait. */
  async function tap(elementOrLabel) {
    const target = typeof elementOrLabel === 'string' ? findButton(elementOrLabel) || findLink(elementOrLabel) : elementOrLabel;
    if (!target) throw new Error(`no control "${elementOrLabel}" on screen. Buttons: ${JSON.stringify(buttons())}; links: ${JSON.stringify(links())}. ${shown()}`);
    if (target.disabled) throw new Error(`"${squash(target)}" is disabled. ${shown()}`);
    await dispatch(target, new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    // Nothing that is not part of the held request may still be on its way, so
    // the screen shows the request in flight — not the request as it was before
    // the press, and not its answer.
    await settle(1);
  }

  async function type(selector, value) {
    const field = typeof selector === 'string' ? input(selector) : selector;
    const prototype =
      field.tagName === 'SELECT' ? window.HTMLSelectElement.prototype : field.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, value);
    await drawing(() =>
      act(async () => {
        field.dispatchEvent(new window.Event(field.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      }),
    );
    await settle(1);
  }

  async function submit(selector = 'form') {
    const form = scope().querySelector(selector);
    if (!form) throw new Error(`no form ${selector} on screen. ${shown()}`);
    await dispatch(form, new window.Event('submit', { bubbles: true, cancelable: true }));
    if (!stub.calls.some((call) => call.pending)) await settle(LAST_SETTLE_MS);
  }

  // The route the router is at. When the router has been taken down there is
  // none: nothing is on display. (The router's own history keeps its last
  // address after its tree has gone, and would otherwise still be reported.)
  const location = () => (reactRoot ? routeNow() : null);

  // A screen of the app a check wants recorded when the app asks for it, and
  // never drawn: `recordedScreen` gives what to hand the router in place of
  // that screen (the router's own `lazy` understands it), and `screensAskedFor`
  // lists the ones the app has asked for since they were last cleared. A screen
  // that the app itself can load in this harness is loaded — and recorded at
  // the same moment; one that it cannot (the home screen needs the whole app
  // around it) is recorded and left undrawn.
  const triedToLoad = new Map();
  function recordedScreen(screen) {
    const file = path.join(ownFolder, `recorded-${screen.replace(/[^A-Za-z0-9]+/g, '-')}.mjs`);
    if (!recordedScreens.some((entry) => entry.file === file)) recordedScreens.push({ screen, file });
    return `harness:${screen}`;
  }
  function forgetScreensAskedFor() {
    screensAskedFor.length = 0;
  }
  // The screens that have been asked for and have not arrived yet.
  function pendingScreens() {
    return screensAskedFor.filter((screen) => !screensArrived.has(screen));
  }
  async function recordedFor(screen) {
    if (triedToLoad.has(screen)) return triedToLoad.get(screen);
    const tried = (async () => {
      try {
        const loaded = await load(`/src/${screen}`);
        const Real = loaded && (loaded.default || loaded);
        if (typeof Real !== 'function') return null;
        return { default: function TheRealScreenNow(name) { return () => { screensAskedFor.push(name); screensArrived.add(name); return Real; }; }(screen) };
      } catch (error) {
        // It could not be loaded here: it stays recorded, and undrawn.
        if (process.env.UI_HARNESS_TRACE_ADDRESS) process.stderr.write('[recorded screen] ' + screen + ' could not be loaded here: ' + String(error && error.message).slice(0, 200) + '\n');
        return null;
      }
    })();
    triedToLoad.set(screen, tried);
    return tried;
  }
  // What the router is given in place of a recorded screen: a screen that is
  // noted when the app asks for it, and draws nothing. A check that wants to
  // know whether the app asks for a screen reads `screensAskedFor`, and never
  // needs the screen itself — the home screen needs the whole app around it,
  // and cannot be drawn here at all. The note is taken once for each time
  // the list was cleared (`forgetScreensAskedFor`), however often the screen
  // is drawn.
  const recordedStandIns = new Map();
  function standInFor(screen) {
    if (!recordedStandIns.has(screen)) {
      recordedStandIns.set(screen, {
        default: function RecordedInsteadOfDrawing(name) {
          return () => {
            if (!screensArrived.has(name)) {
              screensArrived.add(name);
              screensAskedFor.push(name);
            }
            return null;
          };
        }(screen),
      });
    }
    return recordedStandIns.get(screen);
  }
  globalThis.__uiHarness.recordedFor = recordedFor;
  globalThis.__uiHarness.lazyOfTheApp = lazyWithRecordedScreens;
  globalThis.__uiHarness.appPageOnDisplay = () => Boolean(page);
  // The app asks for a screen through the router's `lazy` (src/App.jsx: one
  // line for each screen, HomePage among them). A screen a check has asked to
  // have recorded is handed to the router as it is by the stand-in of
  // react-router-dom; the JSX of a check itself is compiled without the
  // project's own server in front of it, and there `lazy` is the router's
  // own. So the router's `lazy` knows the recorded screens as well, for as
  // long as a page is on display (see `mount`): whichever of the two a tree
  // is built with, the app asking for a recorded screen is recorded.
  let realLazyOfRouter = null;
  function lazyWithRecordedScreens(load) {
    let named = null;
    try {
      named = /harness:([A-Za-z0-9_.\/-]+)/.exec(Function.prototype.toString.call(load));
    } catch {
      named = null;
    }
    if (!named) return realLazyOfRouter(load);
    return realLazyOfRouter(async () => standInFor(named[1]));
  }
  globalThis.__uiHarness.noteScreenAskedFor = (screen) => {
    screensAskedFor.push(screen);
  };

  async function close() {
    await unmount();
    await server.close();
    if (ownScratch) await rm(ownFolder, { recursive: true, force: true });
  }

  return {
    dom,
    window,
    document: window.document,
    React,
    h,
    act,
    router,
    load,
    stub,
    // The stand-in Firebase Auth object: `auth.currentUser` is who the device
    // is signed in as, as the real `auth.currentUser` is.
    auth,
    mount,
    unmount,
    clear,
    clearAll,
    settle,
    until,
    text,
    shown,
    buttons,
    links,
    statusText,
    alerts,
    alert,
    findButton,
    findLink,
    input,
    has,
    click,
    tap,
    type,
    submit,
    goTo,
    signedInAs,
    location,
    // Every destination a screen asked the router for, in order.
    navigations: () => navigationsMade.slice(),
    recordedScreen,
    screensAskedFor: () => screensAskedFor.slice(),
    forgetScreensAskedFor,
    rootFiber: () => (reactRoot ? reactRoot._internalRoot.current : null),
    close,
  };
}

/**
 * Run `main` in an environment where the harness can work. `main` is called
 * when this process was started with NODE_ENV=development (or jsdom is
 * installed already). Otherwise the same command is started once more with
 * NODE_ENV=development in its environment, its output is passed through and
 * its exit code becomes this process's own. So
 *
 *     node scripts/<suite>.mjs
 *
 * works without anything in front of it, on every machine, and there is never
 * more than one extra process.
 */
export async function developmentEnvironment(main) {
  if (process.env.NODE_ENV === 'development' || installed) return main();
  const { spawnSync } = await import('node:child_process');
  const again = spawnSync(process.execPath, process.argv.slice(1), {
    cwd: process.cwd(),
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'development' },
  });
  process.exit(again.status === null ? 1 : again.status);
}

// --- Running the checks in this process ---------------------------------------

/**
 * Load a suite file and run it. The suite receives `ui` and registers its checks
 * with `check(name, fn)`; every check runs against a freshly emptied document.
 */
export async function runSuiteInThisProcess(suitePath, harnessOptions = {}) {
  const ui = await createHarness(harnessOptions);
  const { pathToFileURL } = await import('node:url');
  const suite = await import(pathToFileURL(path.resolve(root, suitePath)).href);
  let passed = 0;
  const failures = [];
  const debug = Boolean(process.env.UI_HARNESS_DEBUG);
  const log = (line) => process.stdout.write(`${line}\n`);
  // A check that hangs — a promise nobody resolves, a wait that never ends —
  // must fail by name instead of stopping the whole run in silence.
  const CHECK_TIMEOUT_MS = Number(process.env.UI_HARNESS_CHECK_TIMEOUT_MS) || 15000;
  const withTimeout = (promise) =>
    Promise.race([
      promise,
      new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error(`the check did not finish within ${CHECK_TIMEOUT_MS / 1000} seconds`)), CHECK_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  const check = async (name, fn) => {
    if (debug) process.stderr.write(`[ui-harness] → ${name}\n`);
    try {
      await ui.clear();
      await withTimeout(Promise.resolve().then(fn));
      passed += 1;
      log(`  ✓ ${name}`);
    } catch (error) {
      failures.push({ name, error });
      log(`  ✗ ${name}`);
    } finally {
      await ui.clear().catch(() => {});
    }
  };
  try {
    await suite.default({ ui, check, log });
  } catch (error) {
    failures.push({ name: 'the suite could not run', error });
  } finally {
    await ui.close();
  }
  return { passed, failures };
}

/**
 * Run a suite in a fresh child of this file. Returns `{ printed, passed, failures }`.
 *
 * NOT USED BY ANYTHING, AND NOT RELIED ON. In the environment this was written
 * in, the child process started here has been seen to sit idle for ever,
 * without running one check and without printing one line, every time (the
 * same suite run in the calling process finishes in a few seconds). The runner
 * therefore runs its checks in its own process (see
 * `developmentEnvironment()` and `verify-password-reset-screens.mjs`), and a
 * child that does not finish is reported as a failure by name instead of
 * being taken for a result.
 */
export async function runSuiteInChild(suitePath, harnessOptions = {}) {
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--run-suite', suitePath, JSON.stringify(harnessOptions)], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NODE_ENV: 'development' },
    timeout: Number(process.env.UI_HARNESS_SUITE_TIMEOUT_MS) || 600000,
  });
  const lines = String(result.stdout || '').split('\n');
  const marker = lines.findIndex((line) => line.startsWith('@@RESULT '));
  const printed = lines.filter((line, index) => index !== marker).join('\n').trim();
  if (marker === -1) {
    return {
      printed,
      passed: 0,
      failures: [{ name: 'the UI harness process did not finish', error: new Error(String(result.stderr || `exit code ${result.status}`).split('\n').slice(0, 14).join('\n')) }],
    };
  }
  const summary = JSON.parse(lines[marker].slice('@@RESULT '.length));
  return { printed, passed: summary.passed, failures: summary.failures.map((failure) => ({ name: failure.name, error: new Error(failure.message) })) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--run-suite') {
  const { passed, failures } = await runSuiteInThisProcess(process.argv[3], process.argv[4] ? JSON.parse(process.argv[4]) : {});
  const plain = failures.map((failure) => ({
    name: failure.name,
    message: String(failure.error?.message || failure.error).split('\n').slice(0, 14).join('\n'),
  }));
  process.stdout.write(`\n@@RESULT ${JSON.stringify({ passed, failures: plain })}\n`);
  process.exitCode = failures.length ? 1 : 0;
}
