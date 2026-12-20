// Firebase Cloud Messaging — server-side sender (FCM HTTP v1).
//
// Server-only. Real pushes are sent here with the Firebase service account;
// nothing in `src/` ever holds an FCM server credential. Tokens are the public
// FCM tokens the app stores in `deviceTokens` (`device_{uid}`, see
// src/services/deviceTokenService.js).
//
// Authentication to FCM uses a short-lived OAuth2 access token minted from the
// service-account key (RS256 JWT signed with node:crypto — no extra
// dependency). The token is cached until shortly before expiry.
//
// Everything is best-effort and injectable (`fetchImpl`) so the logic can be
// unit-tested without real credentials or network access.

import crypto from 'node:crypto';

const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_URL = (projectId) =>
  `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

function serviceAccountFromEnv(env = process.env) {
  if (env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      return JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    } catch {
      return null;
    }
  }
  if (env.FIREBASE_CLIENT_EMAIL && env.FIREBASE_PRIVATE_KEY) {
    return {
      client_email: env.FIREBASE_CLIENT_EMAIL,
      private_key: env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      project_id: env.FIREBASE_PROJECT_ID || '',
    };
  }
  return null;
}

let cachedToken = { token: null, expiresAt: 0 };

/** Mint (and cache) an OAuth2 access token for the FCM service account. */
export async function getFcmAccessToken({ env = process.env, fetchImpl = globalThis.fetch, now = Date.now() } = {}) {
  if (cachedToken.token && cachedToken.expiresAt > now + 60_000) return cachedToken.token;
  const account = serviceAccountFromEnv(env);
  if (!account?.client_email || !account?.private_key) return null;

  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: FCM_SCOPE,
      aud: TOKEN_URL,
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 3600,
    })
  );
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claims}`);
  const signature = signer.sign(account.private_key, 'base64url');
  const jwt = `${header}.${claims}.${signature}`;

  const response = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
    // Token minting is best-effort; never let it hang the function.
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) return null;
  const payload = await response.json();
  if (!payload.access_token) return null;
  cachedToken = {
    token: payload.access_token,
    expiresAt: now + Number(payload.expires_in || 3600) * 1000,
  };
  return cachedToken.token;
}

/** Test seam — drop the cached OAuth token. */
export function resetFcmTokenCache() {
  cachedToken = { token: null, expiresAt: 0 };
}

/**
 * Send one push message through FCM HTTP v1.
 * @returns {Promise<{ok: boolean, id?: string, error?: string}>}
 */
export async function sendPush({
  token,
  title,
  body = '',
  data = {},
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  if (!token) return { ok: false, error: 'no-token' };
  const account = serviceAccountFromEnv(env);
  let accessToken = null;
  try {
    accessToken = await getFcmAccessToken({ env, fetchImpl });
  } catch {
    accessToken = null;
  }
  if (!accessToken || !account?.project_id) return { ok: false, error: 'not-configured' };

  let response;
  try {
    response = await fetchImpl(FCM_URL(account.project_id), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({
        message: {
          token,
          notification: { title: String(title || 'Seedwel Hub'), body: String(body || '') },
          data: Object.fromEntries(
            Object.entries(data || {}).map(([k, v]) => [String(k), String(v ?? '')])
          ),
          webpush: {
            fcmOptions: { link: env.VERIFICATION_CONTINUE_URL
              ? String(env.VERIFICATION_CONTINUE_URL).replace(/\/verify-email\/?$/, '/messages')
              : 'https://seedwelhub.vercel.app/messages' },
            headers: { Urgency: 'high' },
          },
        },
      }),
    });
  } catch (error) {
    // Network failure / timeout: pushes are best-effort and must never throw
    // past this boundary (every execution path returns a result object).
    return { ok: false, error: String(error?.message || error).slice(0, 120) };
  }

  if (response.ok) {
    const payload = await response.json().catch(() => ({}));
    return { ok: true, id: payload.name || null };
  }
  const detail = await response.text().catch(() => '');
  return {
    ok: false,
    error: `${response.status}:${detail.slice(0, 200)}`,
    // FCM reports dead tokens as 404 UNREGISTERED / 400 INVALID_ARGUMENT —
    // the caller can prune them.
    dead: response.status === 404 || /UNREGISTERED|INVALID_ARGUMENT/i.test(detail),
  };
}

/**
 * Push to every active device token registered for `uid`.
 * Dead tokens are deactivated so they are not retried forever.
 * @returns {Promise<{ok: boolean, sent: number, results: Array}>}
 */
export async function sendPushToUser(db, uid, { title, body = '', data = {}, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  if (!uid || !db) return { ok: false, sent: 0, results: [] };
  let tokens = [];
  try {
    const snap = await db.collection('deviceTokens').where('uid', '==', uid).get();
    tokens = snap.docs
      .map((doc) => ({ id: doc.id, ...(doc.data() || {}) }))
      .filter((doc) => doc.active !== false && doc.token);
  } catch {
    return { ok: false, sent: 0, results: [] };
  }
  const results = [];
  for (const record of tokens) {
    // eslint-disable-next-line no-await-in-loop
    const result = await sendPush({ token: record.token, title, body, data, env, fetchImpl });
    results.push(result);
    if (result.dead) {
      // eslint-disable-next-line no-await-in-loop
      await db.collection('deviceTokens').doc(record.id).set({ active: false }, { merge: true }).catch(() => {});
    }
  }
  return { ok: results.some((r) => r.ok), sent: results.filter((r) => r.ok).length, results };
}
