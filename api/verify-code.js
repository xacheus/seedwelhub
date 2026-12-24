// POST /api/verify-code
//
// Validates a six-digit email OTP and flips the account to verified. Firebase
// Authentication is the source of truth: on success the Admin SDK sets
// `emailVerified: true` on the auth record (then the profile mirror). The
// client can never decide verification on its own — every decision happens
// here, server-side, inside the OTP service's atomic validate-and-consume
// step (safe against concurrent and duplicate submissions; a code can be
// consumed exactly once).

import { applyCors, readJsonBody, sendJson, verifyCaller } from '../server/apiUtils.js';
import { resolveCorsOrigin } from '../server/settings.js';
import {
  isAdminConfigured,
  getAdminAuth,
  getAdminDb,
} from '../server/firebaseAdmin.js';
import {
  createFirestoreOtpStore,
  createOtpService,
  finalizeVerification,
  otpSecretFromEnv,
  OtpError,
} from '../server/otpService.js';

export default async function handler(request, response) {
  try {
    applyCors(request, response, resolveCorsOrigin);
    if (request.method === 'OPTIONS') {
      response.statusCode = 204;
      response.end();
      return;
    }
    if (request.method !== 'POST') {
      sendJson(response, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }
    if (!isAdminConfigured()) {
      sendJson(response, 501, { ok: false, configured: false });
      return;
    }

    const caller = await verifyCaller(request, getAdminAuth);
    if (!caller || !caller.uid) {
      sendJson(response, 401, { ok: false, error: 'unauthenticated' });
      return;
    }
    if (caller.emailVerified) {
      // Duplicate submissions after success land here: idempotent and clear.
      sendJson(response, 409, { ok: false, error: 'already-verified' });
      return;
    }

    const body = await readJsonBody(request);
    const code = String(body?.code ?? '').trim();
    if (!/^\d{6}$/.test(code)) {
      sendJson(response, 400, { ok: false, error: 'invalid-code-format' });
      return;
    }

    const service = createOtpService({
      store: createFirestoreOtpStore(getAdminDb()),
      secret: otpSecretFromEnv(process.env),
    });

    try {
      await service.verify({ uid: caller.uid, code });
    } catch (error) {
      if (error instanceof OtpError) {
        const map = {
          'invalid-code': 400,
          'invalid-format': 400,
          'no-active-code': 400,
          'code-expired': 400,
          'too-many-attempts': 429,
        };
        const status = map[error.code] || 400;
        sendJson(response, status, {
          ok: false,
          error: error.code,
          attemptsLeft: Number.isFinite(error.attemptsLeft) ? error.attemptsLeft : undefined,
        });
        return;
      }
      throw error;
    }

    try {
      await finalizeVerification({
        uid: caller.uid,
        adminAuth: getAdminAuth(),
        db: getAdminDb(),
      });
    } catch {
      // The code was consumed but the account flip failed (rare): report it
      // honestly — the user requests a fresh code and completes verification.
      sendJson(response, 500, {
        ok: false,
        error: 'verification-not-completed',
      });
      return;
    }

    sendJson(response, 200, { ok: true, emailVerified: true });
  } catch {
    sendJson(response, 500, { ok: false, error: 'server-error' });
  }
}
