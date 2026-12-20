// Brevo delivery for the six-digit email verification OTP.
//
// Firebase Authentication remains the account authority; this module only
// delivers the code through Brevo. The code is generated and stored (hashed)
// by server/otpService.js — this module must never be handed anything but the
// one-time code for the current send, and must never log it.

import { brevoConfigFromEnv, isBrevoConfigured, sendTransactionalEmail } from './brevo.js';
import { composeAndSendOtpEmail } from './verificationComposer.js';

/**
 * Sends the verification code email through Brevo.
 *
 * @param {object} params
 * @param {string} params.email
 * @param {string} [params.displayName]
 * @param {string} params.code          six-digit OTP for this send only
 * @param {Record<string, string>} [params.env]
 * @param {typeof fetch} [params.fetchImpl]
 * @returns {Promise<{ sent: boolean, reason?: string, messageId?: string | null }>}
 */
export async function sendOtpEmailForUser({
  email,
  displayName = '',
  code,
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  const config = brevoConfigFromEnv(env);
  if (!isBrevoConfigured(config)) {
    return { sent: false, reason: 'not-configured' };
  }

  return composeAndSendOtpEmail({
    email,
    displayName,
    code,
    sendEmail: (mail) => sendTransactionalEmail({ config, fetchImpl, ...mail }),
  });
}
