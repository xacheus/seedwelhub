// POST /api/send-verification
//
// Issues a fresh six-digit email verification code and delivers it through
// Brevo. Replaces the old Firebase action-link flow: no verification link is
// generated anywhere in this workflow. The code is generated server-side with
// a CSPRNG, stored only as a salted HMAC hash (10-minute expiry, 5 attempts,
// 60-second resend cooldown, 5 codes per 15 minutes), and is never logged or
// returned to the client — the response carries only a masked address.

import { applyCors, sendJson, verifyCaller } from '../server/apiUtils.js';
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
import { sendOtpEmailForUser } from '../server/verificationService.js';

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

    const caller = await verifyCaller(request, getAdminAuth);
    if (!caller || !caller.uid) {
      sendJson(response, 401, { sent: false, error: 'unauthenticated' });
      return;
    }
    const email = String(caller.email || '').trim().toLowerCase();
    if (!email) {
      sendJson(response, 400, { sent: false, error: 'missing-email' });
      return;
    }
    if (caller.emailVerified) {
      sendJson(response, 409, { sent: false, error: 'already-verified' });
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

    const service = createOtpService({
      store: createFirestoreOtpStore(getAdminDb()),
      secret: otpSecretFromEnv(process.env),
    });

    let issued;
    try {
      issued = await service.issue({ uid: caller.uid, email });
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
      result = await sendOtpEmailForUser({
        email,
        displayName: caller.name || '',
        code: issued.code,
      });
    } catch (error) {
      if (error instanceof EmailDeliveryError) {
        const limited = error.status === 429;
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
      maskedEmail: maskEmail(email),
      expiresInSeconds: Math.round((issued.expiresAtMs - Date.now()) / 1000),
      cooldownSeconds: Math.round(OTP_RESEND_COOLDOWN_MS / 1000),
    });
  } catch (error) {
    console.error('send-verification failed', {
      status: error?.status ?? null,
      code: error?.code ?? null,
    });
    sendJson(response, 500, { sent: false, error: 'server-error' });
  }
}
