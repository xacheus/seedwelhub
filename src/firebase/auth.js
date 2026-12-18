import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  sendPasswordResetEmail as firebaseSendPasswordResetEmail,
  sendEmailVerification,
  updateProfile,
  applyActionCode,
  fetchSignInMethodsForEmail,
} from 'firebase/auth';
import firebaseConfig, { app } from './config';
import { Capacitor } from '@capacitor/core';
import { getAuthActionSettings } from '../utils/authEmailLinks';
import { APP_ORIGIN } from '../utils/constants';
import { AUTH_ERROR_MESSAGES, describeAuthError } from '../utils/authErrors';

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

export function sendVerificationEmail() {
  const user = auth.currentUser;
  if (!user) return Promise.reject(new Error('Not signed in.'));
  return sendEmailVerification(
    user,
    getAuthActionSettings('verifyEmail', currentEmailActionOrigin())
  );
}

export function getCurrentUser() {
  return auth.currentUser;
}

export function applyEmailVerification(code) {
  return applyActionCode(auth, code);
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
