// POST /api/send-verification
//
// Sends the Seedwel Hub email-verification message through Brevo.
//
// Flow:
//   1. the caller proves who they are with a Firebase ID token,
//   2. the Admin SDK generates a Firebase verification link (Firebase keeps
//      ownership of the single-use, expiring action code),
//   3. Brevo delivers the branded message,
//   4. the client falls back to Firebase's own sender whenever this endpoint
//      reports `configured: false` (so the app works before secrets are set).
//
// Secrets (server-only): FIREBASE_SERVICE_ACCOUNT_JSON or
// FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY, and BREVO_API_KEY +
// BREVO_SENDER_EMAIL. See docs/brevo-email.md.

import { getAdminAuth, isAdminConfigured } from '../server/firebaseAdmin.js';
import { EmailDeliveryError, brevoConfigFromEnv, isBrevoConfigured } from '../server/brevo.js';
import { resolveCorsOrigin } from '../server/settings.js';
import { sendVerificationEmailForUser } from '../server/verificationService.js';

const SEND_COOLDOWN_MS = 60_000;

// Best-effort per-instance throttle. Serverless instances are short-lived, so
// this stops accidental bursts (double clicks, retry loops) but is not a global
// quota; Firebase's own per-address limits still apply.
const lastSentByUser = new Map();

function sendJson(response, status, body) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(body));
}

function readBearerToken(request) {
  const header =
    request.headers?.authorization || request.headers?.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(String(header));
  return match ? match[1].trim() : '';
}

export default async function handler(request, response) {
  const origin = request.headers?.origin;

  // Cross-origin only matters for the Capacitor build (https://localhost).
  // Unknown origins are simply not granted CORS headers.
  const allowedOrigin = resolveCorsOrigin(origin);
  if (allowedOrigin) {
    response.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  }

  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {});
    return;
  }
  if (request.method !== 'POST') {
    sendJson(response, 405, { sent: false, error: 'method-not-allowed' });
    return;
  }

  // Without both credentials there is nothing to do; tell the client so it can
  // use Firebase's built-in sender instead.
  if (!isAdminConfigured() || !isBrevoConfigured(brevoConfigFromEnv())) {
    sendJson(response, 501, { sent: false, configured: false });
    return;
  }

  const idToken = readBearerToken(request);
  if (!idToken) {
    sendJson(response, 401, { sent: false, error: 'unauthenticated' });
    return;
  }

  let decoded;
  try {
    decoded = await getAdminAuth().verifyIdToken(idToken, true);
  } catch {
    sendJson(response, 401, { sent: false, error: 'unauthenticated' });
    return;
  }

  if (!decoded.email) {
    sendJson(response, 400, { sent: false, error: 'missing-email' });
    return;
  }
  if (decoded.email_verified) {
    sendJson(response, 409, { sent: false, error: 'already-verified' });
    return;
  }

  const now = Date.now();
  const lastSent = lastSentByUser.get(decoded.uid) || 0;
  if (now - lastSent < SEND_COOLDOWN_MS) {
    const retryIn = Math.ceil((SEND_COOLDOWN_MS - (now - lastSent)) / 1000);
    response.setHeader('Retry-After', String(retryIn));
    sendJson(response, 429, { sent: false, error: 'rate-limited', retryIn });
    return;
  }
  lastSentByUser.set(decoded.uid, now);

  try {
    const result = await sendVerificationEmailForUser({
      email: decoded.email,
      displayName: decoded.name || '',
    });
    if (!result.sent) {
      sendJson(response, 501, { sent: false, configured: false });
      return;
    }
    sendJson(response, 200, { sent: true, via: 'brevo' });
  } catch (error) {
    if (error instanceof EmailDeliveryError) {
      if (error.code === 'not-configured') {
        sendJson(response, 501, { sent: false, configured: false });
        return;
      }
      if (error.code === 'rate-limited') {
        sendJson(response, 429, { sent: false, error: 'rate-limited' });
        return;
      }
      // Log the provider status only — never the payload, the recipient, or the
      // API key.
      console.error(`[send-verification] Brevo delivery failed (${error.code}, HTTP ${error.status || '-'})`);
      sendJson(response, 502, { sent: false, error: 'delivery-failed' });
      return;
    }
    console.error('[send-verification] unexpected failure:', error?.code || error?.name || 'unknown');
    sendJson(response, 500, { sent: false, error: 'server-error' });
  }
}
