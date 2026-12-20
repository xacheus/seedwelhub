// Thin client for the trusted server endpoints (checkout, notify,
// payment-methods disclosure).
//
// Every call carries the signed-in user's Firebase ID token; the server
// re-verifies it and re-derives everything else from Firestore. Endpoints
// answer `501 { configured: false }` when the deployment has no server
// credentials, and the callers fall back to the legacy client-side paths so
// local development never dead-ends.

import { Capacitor } from '@capacitor/core';
import { getCurrentUser } from '../firebase/auth';
import { APP_ORIGIN } from '../utils/constants';

const API_BASE = import.meta.env.VITE_API_BASE_URL || '';

/** Absolute endpoint URL (the Capacitor WebView cannot use relative paths). */
export function apiUrl(path) {
  if (API_BASE) return `${API_BASE.replace(/\/$/, '')}${path}`;
  return Capacitor.isNativePlatform() ? `${APP_ORIGIN}${path}` : path;
}

/**
 * Call a server endpoint.
 * @returns {Promise<{ ok, status, json }>} — never throws for HTTP statuses;
 * network failures resolve to `{ ok: false, status: 0, json: null, offline: true }`.
 */
export async function apiFetch(path, { method = 'POST', body = null } = {}) {
  const user = getCurrentUser();
  if (!user) return { ok: false, status: 401, json: { error: 'unauthenticated' } };
  let token = '';
  try {
    token = await user.getIdToken();
  } catch {
    return { ok: false, status: 401, json: { error: 'unauthenticated' } };
  }
  try {
    const response = await fetch(apiUrl(path), {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        authorization: `Bearer ${token}`,
      },
      body: body ? JSON.stringify(body) : undefined,
      keepalive: true,
    });
    const contentType = response.headers.get('content-type') || '';
    // A static host answers unknown routes with index.html.
    if (!contentType.includes('application/json')) {
      return { ok: false, status: 501, json: { configured: false } };
    }
    const json = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, json };
  } catch {
    return { ok: false, status: 0, json: null, offline: true };
  }
}

/** True when the response means "this deployment has no server configured". */
export function isUnconfigured(result) {
  return (
    !result ||
    result.status === 501 ||
    result.status === 404 ||
    result.offline === true ||
    (result.json && result.json.configured === false)
  );
}

/**
 * True when the caller may safely fall back to the legacy client-side path
 * (no server configured, unreachable network, or no signed-in user — e.g. the
 * offline test harness). Policy rejections (403, 429, 409) are NOT fallbacks.
 */
export function canFallback(result) {
  return isUnconfigured(result) || result.status === 401;
}
