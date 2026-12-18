// Composes the verification message and hands it to a delivery function.
//
// Kept free of Firebase/network imports so the whole "generate link → build
// template → deliver" sequence can be exercised with fakes in the verification
// suite. `verificationService.js` wires the real Admin SDK and Brevo into it.

import { buildVerificationEmail } from './verificationTemplate.js';

export const VERIFICATION_EXPIRY_HOURS = 24;

/**
 * @param {object} input
 * @param {string} input.email              Recipient address.
 * @param {string} [input.displayName]     Used for the greeting only.
 * @param {(email: string) => Promise<string>} input.generateLink
 *        Firebase-owned action link generator.
 * @param {(mail: object) => Promise<{ messageId?: string|null }>} input.sendEmail
 *        Delivery function (Brevo in production, a spy in tests).
 * @param {number} [input.expiresInHours]
 * @returns {Promise<{ sent: true, messageId: string|null }>}
 */
export async function composeAndSendVerification({
  email,
  displayName = '',
  generateLink,
  sendEmail,
  expiresInHours = VERIFICATION_EXPIRY_HOURS,
}) {
  if (typeof generateLink !== 'function' || typeof sendEmail !== 'function') {
    throw new Error('generateLink and sendEmail are required.');
  }

  // The link is generated first: if Firebase refuses (unknown user, disabled
  // project) no email is sent and no provider quota is spent.
  const link = await generateLink(email);

  const mail = buildVerificationEmail({
    name: displayName,
    email,
    link,
    expiresInHours,
  });

  const result = await sendEmail({ to: email, ...mail });
  return { sent: true, messageId: result?.messageId ?? null };
}
