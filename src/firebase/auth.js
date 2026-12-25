import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail as firebaseSendPasswordResetEmail,
  verifyPasswordResetCode as firebaseVerifyPasswordResetCode,
  confirmPasswordReset as firebaseConfirmPasswordReset,
  updateProfile,
  fetchSignInMethodsForEmail,
} from 'firebase/auth';
import firebaseConfig, { app } from './config';
import { Capacitor } from '@capacitor/core';
import { getAuthActionSettings } from '../utils/authEmailLinks';
import { APP_ORIGIN } from '../utils/constants';
import { AUTH_ERROR_MESSAGES, describeAuthError, RESET_CODE_MAIL_UNAVAILABLE_MESSAGE } from '../utils/authErrors';
import { describePasswordResetError, describeRefusedResetCode, withResetDescription } from '../utils/passwordReset';
export { hasPasswordResetCode as hasPasswordResetActionLink, isPasswordResetCompletion } from '../utils/passwordReset';
import { deliverPasswordResetEmail, federatedProviderLabel, noPasswordError } from '../utils/passwordResetTransport';
import { isResetLinkFallbackStatus, maskResetEmail } from '../utils/resetDelivery';

// Re-export the policy for callers that need to classify a reset response.
export { isResetLinkFallbackStatus };

function currentEmailActionOrigin() {
  if (Capacitor.isNativePlatform()) return APP_ORIGIN;
  return typeof window !== 'undefined' ? window.location.origin : APP_ORIGIN;
}

// Single shared Firebase Authentication instance. If you need to use auth in a
// component, prefer the useAuth hook so that this instance is never duplicated.
export const auth = getAuth(app);

export function createUser(email, password) {
  return createUserWithEmailAndPassword(auth, email, password);
}

export function signIn(email, password) {
  return signInWithEmailAndPassword(auth, email, password);
}

export function logout() {
  return signOut(auth);
}

export function subscribeToAuth(callback) {
  return onAuthStateChanged(auth, callback);
}

export function syncProfile({ displayName, photoURL }) {
  const user = auth.currentUser;
  if (!user) return Promise.resolve(null);
  return updateProfile(user, { displayName, photoURL });
}

// --- Password reset --------------------------------------------------------
//
// The reset request is built from the email address alone (see
// `src/utils/passwordReset.js`): no window, no storage, no time zone, and never
// the host this page happens to be served from. It used to pass a continuation
// URL built from `window.location.origin`; Firebase rejects that URL when the
// host is not an Authorized domain, which is why "Send Password Reset Email"
// failed with "Could not send reset email." on preview hosts and custom
// domains. `deliverPasswordResetEmail` also makes one safe second attempt
// without the optional return URL when Firebase says that part was refused.
//
// `options.user` is the signed-in account when the request comes from inside
// the app. When it is supplied and has no password credential the call fails
// at once with `auth/no-password-credential`, instead of reporting success for
// an email that can never arrive.
//
// The returned promise never rejects with an undescribed error: on failure the
// error carries a `passwordReset` property (message, detail, code, kind), and
// the raw code has been written to the console for the developer.
export async function sendPasswordReset(email, options = {}) {
  if (options.user && !hasPasswordCredential(options.user)) {
    // Raised here rather than sent: Firebase would answer "sent" and deliver
    // nothing. Described like any other reset failure, but never logged — the
    // account owner is being told a fact about their account, not shown an
    // error.
    throw withResetDescription(accountHasNoPassword(options.user), authContext());
  }
  const continueOrigin = options.continueOrigin || APP_ORIGIN;
  try {
    const result = await deliverPasswordResetEmail({
      email,
      continueOrigin,
      // `settings` is the optional continuation part of the reset request —
      // the canonical return URL. Without it Firebase sends the same mail and
      // returns the user to its own page; that second form is used only when
      // Firebase has said the optional part was refused.
      send: (address, settings) =>
        settings
          ? firebaseSendPasswordResetEmail(auth, address, settings)
          : firebaseSendPasswordResetEmail(auth, address),
      fallbackSend: (address) => firebaseSendPasswordResetEmail(auth, address),
    });
    return { ...result, local: false };
  } catch (error) {
    // Every real failure is described once, here: the raw code and the fix go
    // to the console, never to the screen. A `quiet` caller (one that is
    // asking a question rather than sending) gets the same error, described.
    const described = withResetDescription(error, authContext());
    if (options.quiet) throw described;
    throw passwordResetErrorInfo(described);
  }
}

/**
 * Structured, user-safe description of a password-reset failure. Same logging
 * discipline as `authErrorInfo`: the raw code and the fix go to the console,
 * never to the screen.
 */
export function passwordResetErrorInfo(error) {
  const info = describePasswordResetError(error, authContext());
  // An error that already carries its description has already been logged by
  // `sendPasswordReset`; logging it again would double every line.
  if (error?.passwordReset?.message) return info;
  if (
    typeof console !== 'undefined' &&
    info.kindOfFailure !== 'invalid-address' &&
    info.kindOfFailure !== 'unconfirmed' &&
    error?.code !== 'auth/no-password-credential'
  ) {
    console.error(
      `[SeedwelHub auth] password-reset ${info.kindOfFailure} failure (${info.code || 'no code'})`,
      error?.message ? `— ${error.message}` : '',
      info.hint
    );
  }
  return info;
}

/** The diagnostics context (project, host, origin) used for console hints. */
export function authDiagnostics() {
  return authContext();
}

// A linked provider is stored under one of two IDs depending on how the
// account was created: "password" for an email + password sign-in, and the
// older raw "email" for accounts registered before that name was used.
const EMAIL_PASSWORD_PROVIDER_IDS = new Set(['password', 'email']);

/**
 * True when the account can sign in with an email address and a password, i.e.
 * when a password-reset email has somewhere to go. A `user` argument of
 * `undefined` means "the signed-in account"; pass `null` to ask about nobody.
 */
export function hasPasswordCredential(user) {
  const account = user === undefined ? auth.currentUser : user;
  if (!account) return false;
  const providers = Array.isArray(account.providerData)
    ? account.providerData.map((provider) => provider?.providerId).filter(Boolean)
    : [];
  if (!providers.length) {
    // Very old sessions carry no provider list at all.
    return Boolean(account.email);
  }
  return providers.some((id) => EMAIL_PASSWORD_PROVIDER_IDS.has(id));
}

/** Name of the linked provider an account without a password signs in with. */
export function linkedProviderLabel(user = auth.currentUser) {
  return federatedProviderLabel(user);
}

// Firebase's own answers that are about the account, and not about the
// request being turned away as such: the address is not one, no account has
// it, no email and password are enabled, or this account signs in through
// another provider and has no password to reset. Only these are told to a
// caller that asks `quiet`; every other failure stays quiet.
const ACCOUNT_REFUSALS = new Set([
  'auth/invalid-email',
  'auth/user-not-found',
  'auth/operation-not-allowed',
  'auth/no-password-credential',
]);

/** True when a reset failure is a refusal about the account (see ACCOUNT_REFUSALS). */
export function isAccountRefusal(error) {
  return ACCOUNT_REFUSALS.has(String(error?.code || error?.passwordReset?.code || ''));
}

/** Thrown instead of sending a reset email that could never arrive. */
export function accountHasNoPassword(user = auth.currentUser) {
  return noPasswordError(federatedProviderLabel(user));
}

// --- Firebase action-link recovery ----------------------------------------
//
// Firebase's reset mail opens its hosted handler, which carries a one-time
// `oobCode` and forwards to the template's "continue URL" — the in-app
// reset-password screen. Until now the app had no screen for that code:
// following the link dropped the person on the home screen (if they were
// still signed in) or on the login screen, and the only sign that anything had
// happened was the "?passwordReset=complete" banner. `ResetPasswordPage` now
// consumes the code in the app, on every device, through the calls below. The
// URL rules themselves live in `src/utils/passwordReset.js`.

/** Ask Firebase which address a reset code belongs to (and whether it is still valid). */
export function verifyPasswordResetCode(oobCode) {
  return firebaseVerifyPasswordResetCode(auth, String(oobCode ?? '').trim());
}

/**
 * Ask Firebase which address a reset code belongs to, for a link that may
 * have been sent in place of a six-digit code that could not be mailed. The
 * answer is the one verifyPasswordResetCode gives. When Firebase will not
 * have the code, the refusal is the usual one — it has expired; it was used —
 * and is described in plain words, as every refused link is. For a link that
 * was sent for that reason in this page (see noteLinkSentForACode) the
 * description also carries the sentence that says how the link came to be
 * sent: a link that somebody's address merely claims to be one gets the answer
 * every refused link gets. A failure of the check itself — no network, a
 * project that could not be reached — says nothing about the link, and is
 * described like every other reset failure (passwordResetErrorInfo).
 */
export async function verifyResetCodeOfAnyMail(oobCode) {
  try {
    return await verifyPasswordResetCode(oobCode);
  } catch (error) {
    throw refuseLinkForCodeMail(oobCode, error);
  }
}

// Firebase's two answers for a reset link it will not have: the link has
// expired, or it was used already / is not valid.
const RESET_LINK_REFUSALS = new Set(['auth/invalid-action-code', 'auth/expired-action-code']);

// The links of this page that were sent in place of a code that could not be
// mailed: the link's one-time code, and the failure of the request for that
// code. Kept in this module's memory — a page is made once each time the app
// is loaded, and a link is checked in the page it was opened in — and nowhere
// in an address, where anybody could write it.
const linksSentForACode = new Map();

/**
 * Note that a reset link with this one-time code has just been sent in place
 * of a code that could not be mailed; `codeMailError` is the error of that
 * code request (see sendLinkWhenCodeCouldNotBeSent).
 */
export function noteLinkSentForACode(oobCode, codeMailError) {
  const code = String(oobCode ?? '').trim();
  if (!code) return false;
  linksSentForACode.set(code, codeMailError);
  return true;
}

// The failure of the code request a link was sent in place of, when that was
// noted in this page, and null for every other link.
function codeMailFailureOfLink(oobCode) {
  const code = String(oobCode ?? '').trim();
  return code && linksSentForACode.has(code) ? linksSentForACode.get(code) || null : null;
}

// The answer to a link that was checked and refused: the described refusal every
// screen reads (see describeRefusedResetCode), or the described failure of
// the check itself.
function refuseLinkForCodeMail(oobCode, error) {
  const code = String(error?.code || '');
  if (RESET_LINK_REFUSALS.has(code)) {
    // A refusal of the link, in plain words. For a link that was sent in
    // place of a code that could not be mailed, noted in this page when it
    // was sent, the description also says how the link came to be sent.
    return describeRefusedResetCode(oobCode, error, codeMailFailureOfLink(oobCode));
  }
  // Any other failure of the check (no network, a project that could not be
  // reached, a code this app has never met) says nothing about the link. It is
  // described like every other reset failure — once, so that a screen is never
  // left to describe a failure that carried no description — and thrown.
  throw error?.passwordReset?.message ? error : withResetDescription(error, authContext());
}

/** Set the new password for a valid reset code. The code is single-use. */
export function completePasswordReset(oobCode, newPassword) {
  return firebaseConfirmPasswordReset(auth, String(oobCode ?? '').trim(), String(newPassword ?? ''));
}

/**
 * The name of the social provider an address is linked to when that account
 * has no password ("" otherwise). Used by the forgot-password screen, which
 * cannot see a provider list because nobody is signed in. Returns "" on any
 * doubt — an unknown address and a network hiccup both answer "not known" — so
 * the screen never claims something it does not know.
 */
export async function federatedProviderForEmail(email) {
  const address = String(email || '').trim().toLowerCase();
  if (!address) return '';
  try {
    const methods = await fetchSignInMethodsForEmail(auth, address);
    if (!Array.isArray(methods) || !methods.length) return '';
    if (methods.some((method) => EMAIL_PASSWORD_PROVIDER_IDS.has(method))) return '';
    return federatedProviderLabel({ providerData: methods.map((providerId) => ({ providerId })) });
  } catch {
    return '';
  }
}

// Password reset normally uses six-digit CODES delivered by Brevo. The server
// (api/send-reset-code.js) looks the account up by email, issues a crypto-random
// code, stores only its hash, and mails it; api/confirm-reset.js validates the
// submission and sets the new password on the Firebase Auth record via the
// Admin SDK. The client can never decide on its own that a code reset succeeded.
//
// Resilience: when the code path is unconfigured (501) or its delivery fails
// (502), requestPasswordResetOtp falls back to Firebase's own password-reset
// email. That link is sent by Google, so recovery can still work when Brevo is
// down or its sending domain is not authenticated. Rate limits, network errors,
// and other responses do not trigger a second email.
function resetApi(path) {
  const override = import.meta.env.VITE_RESET_API_URL;
  if (path === 'send-reset-code' && override) return override;
  // The Capacitor build serves the SPA from https://localhost, where a relative
  // /api path would not exist — it must call the deployed site instead.
  return Capacitor.isNativePlatform() ? `${APP_ORIGIN}/api/${path}` : `/api/${path}`;
}

async function postReset(path, body) {
  let response;
  try {
    response = await fetch(resetApi(path), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    const error = new Error('Could not reach the password reset service. Check your connection and try again.');
    error.code = 'auth/network-failed';
    throw error;
  }
  return { response, body: await response.json().catch(() => null) };
}

/**
 * The result a screen shows when Firebase's own password-reset email has gone
 * out in place of a code: the person is told to check their inbox for a link
 * instead of a code. No code to expire — the link has Firebase's own
 * (configurable) lifetime. The cooldown matches the server's, so the next
 * attempt may ask the code endpoint again first.
 */
function linkSentResult(email) {
  return {
    status: 'link-sent',
    via: 'firebase',
    maskedEmail: maskResetEmail(email),
    expiresInSeconds: 0,
    cooldownSeconds: 60,
  };
}

/**
 * True when the mail service could not send the code at all — it is not
 * configured, or it could not deliver — as opposed to a request that was
 * refused (too many requests) or could not get through (no network). Only in
 * the first case is a Firebase reset link sent instead, by itself: in the
 * others a second email would be unwanted, or would fail for the same reason.
 */
export function codeDeliveryUnavailable(error) {
  return error?.code === 'auth/otp-not-configured' || error?.code === 'auth/delivery-failed';
}

/**
 * A six-digit reset code could not be sent (see codeDeliveryUnavailable):
 * send Firebase's own password-reset email instead — a link, delivered by
 * Google, which needs no Brevo account — through the app's one reset request
 * (`sendPasswordReset` above), which does not depend on the host the page is
 * served from and sends a refused return URL once more without it. Returns a
 * `link-sent` result.
 *
 * When that link itself cannot be sent, the original error — the code
 * path's — is thrown, so the user sees the accurate cause and the Firebase
 * error is not used as an account-existence oracle. A Firebase refusal about
 * the account rather than about the request (see isAccountRefusal) is thrown
 * as itself: it is what stands between this person and a reset email, and
 * they can do something about it.
 */
export async function sendLinkWhenCodeCouldNotBeSent(email, originalError) {
  // The link goes out so that it can take the place of a code that could not
  // be mailed, and whoever opens it may do so after it has expired. Firebase
  // names the link's one-time code when it says the mail has gone out: that
  // code is noted here, on this device, together with what was said about the
  // code (see verifyResetCodeOfAnyMail).
  const forACodeThatCouldNotBeMailed = Boolean(originalError && codeDeliveryUnavailable(originalError));
  try {
    const result = await sendPasswordReset(email, { quiet: true });
    if (forACodeThatCouldNotBeMailed && result?.oobCode) noteLinkSentForACode(result.oobCode, originalError);
  } catch (linkError) {
    if (isAccountRefusal(linkError)) throw linkError;
    // Keep diagnostics useful without logging the recipient or either email
    // body. The original error remains the user-facing failure.
    if (typeof console !== 'undefined') {
      console.error('[SeedwelHub auth] Firebase reset-link fallback failed', {
        code: linkError?.code || 'unknown',
      });
    }
    throw originalError;
  }
  return linkSentResult(email);
}

/**
 * Requests a fresh six-digit password-reset code for an email. Runs before
 * the user is signed in, so no token is attached. Resending is safe: the
 * server invalidates the previous code and enforces a cooldown. When the code
 * path itself is unavailable the error says so (codeDeliveryUnavailable), and
 * the caller sends Firebase's link instead (sendLinkWhenCodeCouldNotBeSent).
 */
export async function requestPasswordResetOtp(email) {
  const normalized = String(email ?? '').trim();
  if (!normalized) throw new Error('Enter your email address.');

  const { response, body } = await postReset('send-reset-code', {
    email: normalized,
    returnUrl: codeMailReturnPage(normalized),
  });
  if (response.status === 429) {
    const error = new Error('Too many code requests. Please wait before requesting another code.');
    error.code = 'auth/too-many-requests';
    error.retryIn = Number(body?.retryIn) || 60;
    throw error;
  }
  if (isResetLinkFallbackStatus(response.status)) {
    const notConfigured = response.status === 501;
    const error = new Error(
      notConfigured
        ? 'Password reset email is not configured on the server. Please contact support.'
        : RESET_CODE_MAIL_UNAVAILABLE_MESSAGE
    );
    error.code = notConfigured ? 'auth/otp-not-configured' : 'auth/delivery-failed';
    // The code path is unavailable. The caller sends Firebase's link instead
    // (see `sendLinkWhenCodeCouldNotBeSent`): that needs an answer about the
    // link itself, which only the caller can give, so the caller decides.
    throw error;
  }
  if (!response.ok || !body?.sent) {
    const error = new Error('Could not send the reset code. Please try again.');
    error.code = 'auth/reset-send-failed';
    throw error;
  }
  return {
    status: 'sent',
    via: body.via || 'brevo',
    maskedEmail: body.maskedEmail || '',
    expiresInSeconds: Number(body.expiresInSeconds) || 600,
    cooldownSeconds: Number(body.cooldownSeconds) || 60,
  };
}

/**
 * Submits a six-digit code and the new password for server-side validation.
 * On success the server has set the new password on the Firebase Auth record
 * for the account matching the email. The user should then sign in with the
 * new password — we do not auto-sign-in (the code is consumed and the session
 * is not established here). A session this device still held when the password
 * was changed is dropped (see dropSessionAfterPasswordChange).
 */
export async function confirmPasswordReset({ email, code, password }) {
  const normalizedEmail = String(email ?? '').trim();
  if (!normalizedEmail) throw new Error('Enter your email address.');
  if (!/^\d{6}$/.test(String(code ?? '').trim())) {
    throw new Error('Enter the six-digit code from your email.');
  }
  if (String(password ?? '').length < 6) {
    throw new Error('Your password must be at least 6 characters long.');
  }

  const { response, body } = await postReset('confirm-reset', {
    email: normalizedEmail,
    code: String(code ?? '').trim(),
    password,
  });
  if (response.ok && body?.ok) {
    await dropSessionAfterPasswordChange();
    return { ok: true, reset: true };
  }

  const messages = {
    'invalid-code': 'That code is not correct. Check the email and try again.',
    'invalid-code-format': 'Enter the six-digit code from your email.',
    'no-active-code': 'That code is not valid. Press Resend Code to get a new one.',
    'code-expired': 'That code has expired. Press Resend Code to get a new one.',
    'too-many-attempts': 'Too many incorrect attempts. Press Resend Code to get a new code.',
    'invalid-email': 'Enter a valid email address.',
    'password-too-short': 'Your password must be at least 6 characters long.',
    'reset-not-completed': 'The reset could not be completed. Press Resend Code and try again.',
    'server-error': 'Something went wrong. Please try again.',
  };
  const error = new Error(messages[body?.error] || 'Could not reset the password. Please try again.');
  error.code = body?.error || 'reset-failed';
  if (Number.isFinite(body?.attemptsLeft)) error.attemptsLeft = body.attemptsLeft;
  throw error;
}

// Email verification uses six-digit CODES delivered by Brevo — never Firebase
// action links. The server (api/send-verification.js) issues a crypto-random
// code, stores only its hash, and mails it; api/verify-code.js validates the
// submission and flips `emailVerified` on the Firebase Auth record via the
// Admin SDK. The client can never decide on its own that an address is
// verified — it only requests codes and submits them.
function verificationApi(path) {
  const override = import.meta.env.VITE_VERIFICATION_API_URL;
  if (path === 'send-verification' && override) return override;
  // The Capacitor build serves the SPA from https://localhost, where a relative
  // /api path would not exist — it must call the deployed site instead.
  return Capacitor.isNativePlatform() ? `${APP_ORIGIN}/api/${path}` : `/api/${path}`;
}

async function postVerification(path, body, token) {
  let response;
  try {
    response = await fetch(verificationApi(path), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    const error = new Error('Could not reach the verification service. Check your connection and try again.');
    error.code = 'auth/network-failed';
    throw error;
  }
  return { response, body: await response.json().catch(() => null) };
}

/**
 * Requests a fresh six-digit verification code for the signed-in user.
 * Resending is safe: the server invalidates the previous code and enforces a
 * cooldown, so exactly one code is valid at a time.
 */
export async function requestVerificationOtp() {
  const user = auth.currentUser;
  if (!user) throw new Error('Not signed in.');
  const token = await user.getIdToken().catch(() => '');
  if (!token) throw new Error('Not signed in.');

  const { response, body } = await postVerification('send-verification', {}, token);
  if (response.status === 409) return { status: 'already-verified' };
  if (response.status === 429) {
    const error = new Error('Too many code requests. Please wait before requesting another code.');
    error.code = 'auth/too-many-requests';
    error.retryIn = Number(body?.retryIn) || 60;
    throw error;
  }
  if (response.status === 501) {
    const error = new Error('Email verification is not configured on the server. Please contact support.');
    error.code = 'auth/otp-not-configured';
    throw error;
  }
  if (!response.ok || !body?.sent) {
    throw new Error('Could not send the verification code. Please try again.');
  }
  return {
    status: 'sent',
    maskedEmail: body.maskedEmail || '',
    expiresInSeconds: Number(body.expiresInSeconds) || 600,
    cooldownSeconds: Number(body.cooldownSeconds) || 60,
  };
}

/**
 * Submits a six-digit code for server-side validation. On success the server
 * has set `emailVerified: true` on the Firebase Auth record; we reload the
 * user and force-refresh the ID token so the app (and Firestore rules that
 * read `request.auth.token.email_verified`) see it immediately.
 */
export async function verifyVerificationOtp(code) {
  const user = auth.currentUser;
  if (!user) throw new Error('Not signed in.');
  const token = await user.getIdToken().catch(() => '');
  if (!token) throw new Error('Not signed in.');

  const { response, body } = await postVerification(
    'verify-code',
    { code: String(code ?? '').trim() },
    token
  );
  if ((response.ok && body?.ok) || (response.status === 409 && body?.error === 'already-verified')) {
    await user.reload();
    await user.getIdToken(true);
    const confirmed = Boolean(auth.currentUser?.emailVerified);
    if (!confirmed) {
      const error = new Error('Your code was accepted but the update is still syncing. Please request a new code and try again.');
      error.code = 'auth/verify-not-confirmed';
      throw error;
    }
    return { ok: true, emailVerified: true };
  }

  const messages = {
    'invalid-code': 'That code is not correct. Check the email and try again.',
    'invalid-code-format': 'Enter the six-digit code from your email.',
    'no-active-code': 'You need a verification code. Press Resend Code and check your email.',
    'code-expired': 'That code has expired. Press Resend Code to get a new one.',
    'too-many-attempts': 'Too many incorrect attempts. Press Resend Code to get a new code.',
    'verification-not-completed': 'Verification could not be completed. Press Resend Code and try again.',
    unauthenticated: 'Your session expired. Please sign in again.',
    'server-error': 'Something went wrong. Please try again.',
  };
  const error = new Error(messages[body?.error] || 'Could not verify the code. Please try again.');
  error.code = body?.error || 'verify-failed';
  if (Number.isFinite(body?.attemptsLeft)) error.attemptsLeft = body.attemptsLeft;
  throw error;
}

export function getCurrentUser() {
  return auth.currentUser;
}

export async function checkEmailExists(email) {
  try {
    const methods = await fetchSignInMethodsForEmail(auth, email);
    return methods.length > 0;
  } catch (error) {
    return false;
  }
}

// Raw Firebase Auth error codes are mapped to friendly, actionable messages in
// `src/utils/authErrors.js` (pure, unit-tested). We never surface a raw code to
// users, but we *do* log the code plus fix-it guidance to the console so a
// failure is diagnosable instead of ending at "Something went wrong.".
export { AUTH_ERROR_MESSAGES };

function authContext() {
  const hasWindow = typeof window !== 'undefined';
  return {
    projectId: firebaseConfig.projectId,
    hostname: hasWindow ? window.location.hostname : '',
    origin: hasWindow ? window.location.origin : APP_ORIGIN,
  };
}

/**
 * Full diagnostics for an auth failure: a user-safe message, the raw code and
 * a developer hint. Used by the auth screens so the cause can be shown in
 * development (`?authDebug=1`) and logged to the console in production.
 */
export function authErrorInfo(error) {
  const info = describeAuthError(error, authContext());
  // Log once per failure: the raw code and the exact console setting to fix.
  // Credential mistakes are expected user input and stay quiet.
  if (typeof console !== 'undefined' && info.kind !== 'credentials') {
    console.error(
      `[SeedwelHub auth] ${info.kind} failure (${info.code || 'no code'})`,
      error?.message ? `— ${error.message}` : '',
      info.hint
    );
  }
  return info;
}

export function friendlyAuthError(error) {
  return authErrorInfo(error).message;
}

// Exported for callers that only have an error object and no Firebase context.
export { describeAuthError };

export function isEmailVerified() {
  const user = auth.currentUser;
  return Boolean(user && user.emailVerified);
}

/**
 * Wait until Firebase Auth has restored (or ruled out) a session. Used only by
 * the password-reset action-link route, which must decide between the
 * new-password form and the login screen and must not do so before the stored
 * session has been read on this device.
 */
export function waitForAuthReady() {
  return new Promise((resolve) => {
    if (typeof auth.authStateReady === 'function') {
      auth.authStateReady().then(() => resolve(auth.currentUser), () => resolve(auth.currentUser));
      return;
    }
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      unsubscribe();
      resolve(user);
    });
  });
}
