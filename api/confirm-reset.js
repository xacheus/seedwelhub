// POST /api/confirm-reset
//
// Validates a six-digit password-reset code and sets a new password for the
// account. Firebase Authentication is the source of truth: on success the
// Admin SDK updates the password on the auth record. The client can never set
// a password on its own — the new password is written here, server-side, only
// after the OTP service has atomically validated and consumed the code (safe
// against concurrent and duplicate submissions; a code is consumed exactly
// once, and a consumed code can never set the password twice).
//
// Like the send endpoint this runs before the user is signed in, so there is
// no Bearer token. The account is located by the email submitted with the
// code; the password change is then applied to that account's uid.

import { applyCors, readJsonBody, sendJson } from '../server/apiUtils.js';
import { resolveCorsOrigin } from '../server/settings.js';
import {
  isAdminConfigured,
  getAdminAuth,
  getAdminDb,
} from '../server/firebaseAdmin.js';
import {
  createFirestoreOtpStore,
  createOtpService,
  otpSecretFromEnv,
  OtpError,
} from '../server/otpService.js';

const RESET_OTP_COLLECTION = 'passwordResetOtps';
// Mirrors the app's client-side password rule (>= 6 chars) — enforced here so
// the server is the final authority and never accepts a weak password.
const PASSWORD_MIN_LENGTH = 6;

async function findAccountByEmail(email, getAdminAuth) {
  try {
    const user = await getAdminAuth().getUserByEmail(email);
    if (!user) return null;
    return {
      uid: user.uid,
      email: user.email ? user.email.toLowerCase() : email,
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
      sendJson(response, 405, { ok: false, error: 'method-not-allowed' });
      return;
    }
    if (!isAdminConfigured()) {
      sendJson(response, 501, { ok: false, configured: false });
      return;
    }

    const body = await readJsonBody(request);
    const email = String(body?.email ?? '').trim().toLowerCase();
    const code = String(body?.code ?? '').trim();
    const password = String(body?.password ?? '');

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      sendJson(response, 400, { ok: false, error: 'invalid-email' });
      return;
    }
    if (!/^\d{6}$/.test(code)) {
      sendJson(response, 400, { ok: false, error: 'invalid-code-format' });
      return;
    }
    if (password.length < PASSWORD_MIN_LENGTH) {
      sendJson(response, 400, {
        ok: false,
        error: 'password-too-short',
        minLength: PASSWORD_MIN_LENGTH,
      });
      return;
    }

    const account = await findAccountByEmail(email, getAdminAuth());
    if (!account) {
      // Same generic failure as a wrong code so the endpoint does not leak
      // whether the email is registered.
      sendJson(response, 400, { ok: false, error: 'no-active-code' });
      return;
    }

    const service = createOtpService({
      store: createFirestoreOtpStore(getAdminDb(), {
        collection: RESET_OTP_COLLECTION,
      }),
      secret: otpSecretFromEnv(process.env),
    });

    try {
      await service.verify({ uid: account.uid, code });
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

    // The code is consumed. Set the new password on the auth record (the
    // source of truth). This is the only place a password is ever written.
    try {
      await getAdminAuth().updateUser(account.uid, { password });
    } catch {
      // The code was consumed but the password write failed (rare): report it
      // honestly — the user requests a fresh code and completes the reset.
      sendJson(response, 500, {
        ok: false,
        error: 'reset-not-completed',
      });
      return;
    }

    sendJson(response, 200, { ok: true, reset: true });
  } catch {
    sendJson(response, 500, { ok: false, error: 'server-error' });
  }
}
