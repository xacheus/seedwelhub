// Firebase Admin initialisation for the server-side email endpoints.
//
// Credentials come from the deployment's encrypted environment only. Accepted
// forms:
//   FIREBASE_SERVICE_ACCOUNT_JSON = the whole service-account JSON (one line)
// or the individual fields:
//   FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, FIREBASE_PRIVATE_KEY
//
// Nothing here is ever imported by `src/` — the browser bundle must not contain
// a service account.

import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

function normalizeKey(value = '') {
  return String(value).replace(/\\n/g, '\n');
}

/** @returns {{ project_id?: string, client_email: string, private_key: string } | null} */
export function parseServiceAccount(env = process.env) {
  if (env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const parsed = JSON.parse(normalizeKey(env.FIREBASE_SERVICE_ACCOUNT_JSON));
      if (parsed?.client_email && parsed?.private_key) return parsed;
    } catch {
      /* fall through to the individual variables */
    }
  }
  if (env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY) {
    return {
      project_id: env.FIREBASE_PROJECT_ID || undefined,
      client_email: env.FIREBASE_CLIENT_EMAIL,
      private_key: normalizeKey(env.FIREBASE_PRIVATE_KEY),
    };
  }
  return null;
}

export function isAdminConfigured(env = process.env) {
  return Boolean(parseServiceAccount(env));
}

export function getAdminApp(env = process.env) {
  const existing = getApps()[0];
  if (existing) return existing;
  const account = parseServiceAccount(env);
  if (!account) throw new Error('Firebase Admin is not configured.');
  return initializeApp({
    credential: cert({
      projectId: account.project_id,
      clientEmail: account.client_email,
      privateKey: account.private_key,
    }),
    projectId: account.project_id,
  });
}

export function getAdminAuth(env = process.env) {
  return getAuth(getAdminApp(env));
}

export function getAdminDb(env = process.env) {
  return getFirestore(getAdminApp(env));
}
