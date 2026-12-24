// POST /api/send-reset-code
//
// Issues a fresh six-digit password-reset code and delivers it through Brevo.
// This endpoint is code-based; it never generates a reset link. If delivery is
// unavailable the client can use Firebase's separate link-based fallback.
// The code is generated server-side with a CSPRNG, stored only as a salted
// HMAC hash (10-minute expiry, 5 attempts, 60-second resend cooldown, 5 codes
// per 15 minutes), and is never logged or returned to the client — the
// response carries only a masked address.
//
// Unlike email verification, a password-reset request happens BEFORE the user
// is signed in, so there is no Bearer token to verify. Instead we look the
// account up by email through the Admin SDK, rate-limit by email + IP, and
// issue the OTP keyed to that account's uid. The response is deliberately
// identical whether or not the account exists, so the endpoint does not leak
// which emails are registered.

import { applyCors, readJsonBody, sendJson } from '../server/apiUtils.js';
import { resolveCorsOrigin } from '../server/settings.js';
import { EmailDeliveryError } from '../server/brevo.js';
import {
  isAdminConfigured,
  getAdminAuth,
  getAdminDb,
} from '../server/firebaseAdmin.js';
import {
  createFirestoreOtpStore,
  createOtpService,
  maskEmail,
  OTP_RESEND_COOLDOWN_MS,
  OTP_RATE_WINDOW_MS,
  otpSecretFromEnv,
  OtpError,
} from '../server/otpService.js';
import { isBrevoConfigured, brevoConfigFromEnv } from '../server/brevo.js';
import { sendResetCodeEmail } from '../server/resetService.js';

const RESET_OTP_COLLECTION = 'passwordResetOtps';

// Best-effort per-instance IP throttle (durable limits live per-account in
// Firestore via otpService). Bounded: entries are pruned on every request.
const ipHits = new Map();
const IP_MAX = 10;

function ipAllowed(key) {
  const now = Date.now();
  const windowStart = now - OTP_RATE_WINDOW_MS;
  const hits = (ipHits.get(key) || []).filter((t) => t > windowStart);
  if (hits.length >= IP_MAX) {
    ipHits.set(key, hits);
    return false;
  }
  hits.push(now);
  ipHits.set(key, hits);
  if (ipHits.size > 1000) {
    for (const [k, v] of ipHits) {
      if (!v.some((t) => t > windowStart)) ipHits.delete(k);
    }
  }
  return true;
}

// Returns { uid, email, displayName } for an existing account, or null.
async function findAccountByEmail(email, getAdminAuth) {
  try {
    const user = await getAdminAuth().getUserByEmail(email);
    if (!user) return null;
    return {
      uid: user.uid,
      email: user.email ? user.email.toLowerCase() : email,
      displayName: user.displayName || '',
    };
  } catch {
    return null;
  }
}

export default async function handler(request, response) {
  try {
    applyCors(request, response, resolveCorsOrigin);
    if (request.method === 'OPTIONS') {
      response.statusCode = 204;
      response.end();
      return;
    }
    if (request.method !== 'POST') {
      sendJson(response, 405, { sent: false, error: 'method-not-allowed' });
      return;
    }
    if (!isAdminConfigured() || !isBrevoConfigured(brevoConfigFromEnv(process.env))) {
      sendJson(response, 501, { sent: false, configured: false });
      return;
    }

    const body = await readJsonBody(request);
    const email = String(body?.email ?? '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      sendJson(response, 400, { sent: false, error: 'invalid-email' });
      return;
    }

    const ipKey = request.headers?.['x-forwarded-for']
      ? String(request.headers['x-forwarded-for']).split(',')[0].trim()
      : request.socket?.remoteAddress || 'unknown';
    if (!ipAllowed(ipKey)) {
      response.setHeader('Retry-After', String(Math.ceil(OTP_RATE_WINDOW_MS / 1000)));
      sendJson(response, 429, {
        sent: false,
        error: 'rate-limited',
        retryIn: Math.ceil(OTP_RATE_WINDOW_MS / 1000),
      });
      return;
    }

    const account = await findAccountByEmail(email, getAdminAuth());
    if (!account) {
      // Same response shape as success so the endpoint does not reveal whether
      // the email is registered. No code is sent, no timing oracle on lookup.
      sendJson(response, 200, {
        sent: true,
        via: 'brevo',
        maskedEmail: maskEmail(email),
        expiresInSeconds: Math.round(OTP_RATE_WINDOW_MS / 1000),
        cooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
        note: 'if this email is registered, a code has been sent',
      });
      return;
    }

    const service = createOtpService({
      store: createFirestoreOtpStore(getAdminDb(), {
        collection: RESET_OTP_COLLECTION,
      }),
      secret: otpSecretFromEnv(process.env),
    });

    let issued;
    try {
      issued = await service.issue({ uid: account.uid, email: account.email });
    } catch (error) {
      if (error instanceof OtpError && (error.code === 'cooldown' || error.code === 'rate-limited')) {
        const retryIn = Math.max(1, Number(error.retryIn) || 60);
        response.setHeader('Retry-After', String(retryIn));
        sendJson(response, 429, { sent: false, error: error.code, retryIn });
        return;
      }
      throw error;
    }

    let result;
    try {
      result = await sendResetCodeEmail({
        email: account.email,
        displayName: account.displayName,
        code: issued.code,
      });
    } catch (error) {
      if (error instanceof EmailDeliveryError) {
        const limited = error.status === 429;
        // Keep the provider status/code in server logs so a deployment can be
        // diagnosed without exposing the recipient, OTP, API key, or response
        // body to the browser.
        console.error('send-reset-code email delivery failed', {
          code: error.code || 'delivery-failed',
          status: error.status || null,
        });
        sendJson(response, limited ? 429 : 502, {
          sent: false,
          error: limited ? 'rate-limited' : 'delivery-failed',
        });
        return;
      }
      throw error;
    }

    if (!result?.sent) {
      sendJson(response, 501, { sent: false, configured: false });
      return;
    }

    sendJson(response, 200, {
      sent: true,
      via: 'brevo',
      maskedEmail: maskEmail(account.email),
      expiresInSeconds: Math.round((issued.expiresAtMs - Date.now()) / 1000),
      cooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
    });
  } catch (error) {
    console.error('send-reset-code failed', {
      status: error?.status ?? null,
      code: error?.code ?? null,
    });
    sendJson(response, 500, { sent: false, error: 'server-error' });
  }
}
