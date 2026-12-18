// Generates a Firebase verification link with the Admin SDK and delivers it
// through Brevo.
//
// Why the link is generated server-side: Firebase Authentication's built-in
// sender cannot be pointed at Brevo (Auth has no SMTP setting). Generating the
// action link ourselves keeps Firebase as the authority — the code is still
// issued, single-use and expiry-checked by Firebase — while Brevo becomes the
// delivery channel.

import { getAdminAuth, isAdminConfigured } from './firebaseAdmin.js';
import { brevoConfigFromEnv, isBrevoConfigured, sendTransactionalEmail } from './brevo.js';
import { continueUrlFromEnv } from './settings.js';
import { composeAndSendVerification } from './verificationComposer.js';

export { VERIFICATION_EXPIRY_HOURS } from './verificationComposer.js';

/**
 * @returns {Promise<{ sent: boolean, reason?: string, messageId?: string|null }>}
 */
export async function sendVerificationEmailForUser({
  email,
  displayName = '',
  env = process.env,
  fetchImpl = globalThis.fetch,
}) {
  if (!isAdminConfigured(env)) return { sent: false, reason: 'not-configured' };

  const config = brevoConfigFromEnv(env);
  if (!isBrevoConfigured(config)) return { sent: false, reason: 'not-configured' };

  // `handleCodeInApp: false` keeps Firebase's hosted action handler in the
  // click path, so the one-time code is redeemed by Firebase (not by the SPA)
  // and then bounces to the authorised continue URL.
  const continueUrl = continueUrlFromEnv(env);

  return composeAndSendVerification({
    email,
    displayName,
    generateLink: (address) =>
      getAdminAuth(env).generateEmailVerificationLink(address, {
        url: continueUrl,
        handleCodeInApp: false,
      }),
    sendEmail: (mail) =>
      sendTransactionalEmail({ config, fetchImpl, ...mail }),
  });
}
