// Verification-OTP email orchestration: validates the code shape, builds the
// branded template, and hands the mail to an injected sender (Brevo).
// Pure and dependency-injected so scripts/verify-*.mjs can exercise the whole
// generate -> build -> deliver chain with fakes.

import { buildVerificationOtpEmail } from './verificationTemplate.js';

export const OTP_EXPIRY_MINUTES = 10;

/**
 * @param {object} params
 * @param {string} params.email
 * @param {string} [params.displayName]
 * @param {string} params.code            six-digit OTP (never logged here)
 * @param {number} [params.expiresInMinutes]
 * @param {(mail: object) => Promise<object>} params.sendEmail
 */
export async function composeAndSendOtpEmail({
  email,
  displayName = '',
  code,
  expiresInMinutes = OTP_EXPIRY_MINUTES,
  sendEmail,
}) {
  if (typeof sendEmail !== 'function') {
    throw new Error('composeAndSendOtpEmail requires a sendEmail function.');
  }
  const mail = buildVerificationOtpEmail({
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
