// Password-reset-OTP email orchestration: validates the code shape, builds the
// branded template, and hands the mail to an injected sender (Brevo).
// Pure and dependency-injected so scripts/verify-*.mjs can exercise the whole
// generate -> build -> deliver chain with fakes.

import { buildResetOtpEmail } from './resetPasswordTemplate.js';

export const RESET_EXPIRY_MINUTES = 10;

/**
 * @param {object} params
 * @param {string} params.email
 * @param {string} [params.displayName]
 * @param {string} params.code            six-digit OTP (never logged here)
 * @param {number} [params.expiresInMinutes]
 * @param {(mail: object) => Promise<object>} params.sendEmail
 */
export async function composeAndSendResetEmail({
  email,
  displayName = '',
  code,
  expiresInMinutes = RESET_EXPIRY_MINUTES,
  sendEmail,
}) {
  if (typeof sendEmail !== 'function') {
    throw new Error('composeAndSendResetEmail requires a sendEmail function.');
  }
  const mail = buildResetOtpEmail({
    name: displayName,
    email,
    code,
    expiresInMinutes,
  });
  const result = await sendEmail({ to: email, ...mail });
  return {
    sent: true,
    messageId: result?.messageId ?? null,
  };
}
