import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail as firebaseSendPasswordResetEmail,
  updateProfile,
  fetchSignInMethodsForEmail,
} from 'firebase/auth';
import firebaseConfig, { app } from './config';
import { Capacitor } from '@capacitor/core';
import { getAuthActionSettings } from '../utils/authEmailLinks';
import { APP_ORIGIN } from '../utils/constants';
import { AUTH_ERROR_MESSAGES, describeAuthError } from '../utils/authErrors';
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

export function sendPasswordReset(email) {
  return firebaseSendPasswordResetEmail(
    auth,
    email,
    getAuthActionSettings('resetPassword', currentEmailActionOrigin())
  );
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
 * Fallback used when the Brevo code-send is unavailable (unconfigured or
 * delivery failed). Sends Firebase's own password-reset email — a link,
 * delivered by Google, which needs no Brevo account. We return a
 * `link-sent` result so the UI can tell the user to check their inbox for a
 * link instead of a code. If the link send itself fails we re-throw the
 * original code-path error so the user sees the accurate cause and the
 * Firebase error is not used as an account-existence oracle.
 */
async function fallbackToLinkReset(email, originalError) {
  try {
    await sendPasswordReset(email);
  } catch (linkError) {
    // Keep diagnostics useful without logging the recipient or either email
    // body. The original error remains the user-facing failure.
    if (typeof console !== 'undefined') {
      console.error('[SeedwelHub auth] Firebase reset-link fallback failed', {
        code: linkError?.code || 'unknown',
      });
    }
    throw originalError;
  }
  return {
    status: 'link-sent',
    via: 'firebase',
    maskedEmail: maskResetEmail(email),
    // No code to expire; the link has Firebase's own (configurable) lifetime.
    expiresInSeconds: 0,
    // Match the server's resend cooldown; the next attempt may retry the code
    // endpoint before falling back to Firebase again.
    cooldownSeconds: 60,
  };
}

/**
 * Requests a fresh six-digit password-reset code for an email. Runs before
 * the user is signed in, so no token is attached. Resending is safe: the
 * server invalidates the previous code and enforces a cooldown. If the code
 * path is unavailable it transparently falls back to Firebase's link reset.
 */
export async function requestPasswordResetOtp(email) {
  const normalized = String(email ?? '').trim();
  if (!normalized) throw new Error('Enter your email address.');

  const { response, body } = await postReset('send-reset-code', { email: normalized });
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
        : 'The email service could not send the code. Please try again in a few minutes.'
    );
    error.code = notConfigured ? 'auth/otp-not-configured' : 'auth/delivery-failed';
    // The code path is unavailable — fall back to Firebase's link reset so the
    // user is not blocked. If that also fails we surface the original problem.
    return fallbackToLinkReset(normalized, error);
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
 * is not established here).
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
