// Password-reset OTP: template, composer, API/client wiring, and the explicit
// Firebase link fallback used only when code delivery is unavailable.
//
// Verifies the reset template carries the code and never a Firebase action
// link, the composer refuses malformed codes before any send, the API handlers
// + screen + Firestore rule preserve the code flow, and the client fallback is
// limited to the two retryable delivery/configuration responses.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  buildResetOtpEmail,
} from '../server/resetPasswordTemplate.js';
import {
  composeAndSendResetEmail,
  RESET_EXPIRY_MINUTES,
} from '../server/resetComposer.js';
import {
  isResetLinkFallbackStatus,
  maskResetEmail,
} from '../src/utils/resetDelivery.js';

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

console.log('\nRESET TEMPLATE & COMPOSER');

await check('template carries the six-digit code and a reset subject', () => {
  const mail = buildResetOtpEmail({
    name: 'Chanda',
    email: 'chanda@example.com',
    code: '246801',
    expiresInMinutes: 10,
  });
  assert.equal(mail.subject, 'Reset your Seedwel Hub password');
  assert.ok(mail.htmlContent.includes('246801'));
  assert.ok(mail.textContent.includes('246801'));
  assert.match(mail.textContent, /expires in 10 minutes/i);
  assert.match(mail.textContent, /admin@xacheus\.com/);
});

await check('template never carries a Firebase action link or reset link', () => {
  const mail = buildResetOtpEmail({
    name: 'N',
    email: 'n@e.com',
    code: '135790',
    expiresInMinutes: 10,
  });
  const blob = `${mail.subject}\n${mail.htmlContent}\n${mail.textContent}`;
  // The code-based reset mails a code — no action link, no continue-link.
  assert.doesNotMatch(blob, /action=\w/);
  assert.doesNotMatch(blob, /mode=resetPassword/);
  assert.doesNotMatch(blob, /oobCode/);
});

await check('composer puts the code in the mail and returns no code', async () => {
  const sent = [];
  const result = await composeAndSendResetEmail({
    email: 'buyer@example.com',
    displayName: 'Chanda',
    code: '135790',
    sendEmail: async (mail) => {
      sent.push(mail);
      return { messageId: 'm1' };
    },
  });
  assert.equal(result.messageId, 'm1');
  assert.equal(sent[0].subject, 'Reset your Seedwel Hub password');
  assert.ok(sent[0].htmlContent.includes('135790'));
  assert.ok(sent[0].textContent.includes('135790'));
  assert.equal(JSON.stringify(result).includes('135790'), false);
});

await check('composer refuses malformed codes before any send', async () => {
  let delivered = 0;
  await assert.rejects(
    () => composeAndSendResetEmail({
      email: 'a@b.co',
      code: '12ab',
      sendEmail: async () => { delivered += 1; return {}; },
    }),
    /six-digit code/
  );
  assert.equal(delivered, 0);
});

await check('composer default expiry is 10 minutes', () => {
  assert.equal(RESET_EXPIRY_MINUTES, 10);
});

console.log('\nRESET DELIVERY FALLBACK POLICY');

await check('only unconfigured and delivery-failed responses trigger link fallback', () => {
  for (const status of [501, 502, '501', '502']) {
    assert.equal(isResetLinkFallbackStatus(status), true, `${status} should fall back`);
  }
  for (const status of [0, 200, 400, 429, 500, null, undefined]) {
    assert.equal(isResetLinkFallbackStatus(status), false, `${status} must not fall back`);
  }
});

await check('link-fallback destination is masked before it reaches the UI', () => {
  const masked = maskResetEmail('chanda@example.com');
  assert.notEqual(masked, 'chanda@example.com');
  assert.match(masked, /^c•+@example\.com$/);
  assert.equal(maskResetEmail('not-an-email'), '••••••');
});

console.log('\nWIRING (static): handlers, screen, rules');

const apiSend = await read('api/send-reset-code.js');
const apiConfirm = await read('api/confirm-reset.js');
const authSource = await read('src/firebase/auth.js');
const pageSource = await read('src/pages/ForgotPasswordPage.jsx');
const rulesSource = await read('firestore.rules');

await check('send-reset-code issues hashed codes through the OTP service', () => {
  assert.match(apiSend, /createOtpService/);
  assert.match(apiSend, /createFirestoreOtpStore/);
  assert.match(apiSend, /passwordResetOtps/);
  assert.match(apiSend, /otpSecretFromEnv/);
  assert.match(apiSend, /sendResetCodeEmail/);
  assert.match(apiSend, /maskedEmail/);
  // The send endpoint runs before sign-in — it locates the account by email,
  // not by a verified caller token.
  assert.match(apiSend, /getUserByEmail/);
  assert.doesNotMatch(apiSend, /verifyCaller/);
  assert.doesNotMatch(apiSend, /generateEmailVerificationLink/);
  assert.doesNotMatch(apiSend, /sendPasswordResetEmail/);
});

await check('confirm-reset validates the code then sets the password server-side', () => {
  assert.match(apiConfirm, /service\.verify/);
  assert.match(apiConfirm, /updateUser\(/);
  assert.match(apiConfirm, /passwordResetOtps/);
  // Password policy enforced server-side; no client-side trust.
  assert.match(apiConfirm, /PASSWORD_MIN_LENGTH/);
  // No Firebase link machinery.
  assert.doesNotMatch(apiConfirm, /applyActionCode\(/);
  assert.doesNotMatch(apiConfirm, /sendPasswordResetEmail/);
});

await check('reset screen keeps the code UI and has a separate link-sent state', () => {
  assert.match(pageSource, /OTP_LENGTH = 6/);
  assert.match(pageSource, /Reset password with a code/);
  assert.match(pageSource, /six-digit code/);
  assert.match(pageSource, /requestPasswordResetOtp/);
  assert.match(pageSource, /confirmPasswordReset/);
  assert.match(pageSource, /result\.status === 'link-sent'/);
  assert.match(pageSource, /Check your email/);
  assert.match(pageSource, /Send another link/);
  // The screen never calls the Firebase link request itself. It sends a link in
  // two ways only: by itself, through `sendLinkWhenCodeCouldNotBeSent`, when
  // the code could not be mailed; and when the person presses the button that
  // asks for one, through the app's one shared reset request.
  assert.match(pageSource, /sendLinkWhenCodeCouldNotBeSent/);
  assert.match(pageSource, /usePasswordReset\(/);
  assert.doesNotMatch(pageSource, /sendPasswordReset\(/);
  assert.doesNotMatch(pageSource, /alert\(/);
  assert.doesNotMatch(pageSource, /window\.open\(/);
  assert.doesNotMatch(pageSource, /location\.href *=/);
});

await check('client posts code requests and isolates the Firebase link fallback', () => {
  assert.match(authSource, /requestPasswordResetOtp/);
  assert.match(authSource, /confirmPasswordReset/);
  assert.match(authSource, /postReset\('send-reset-code'/);
  assert.match(authSource, /confirm-reset/);
  assert.match(authSource, /status: 'link-sent'/);
  assert.match(authSource, /response\.status === 429/);
  // The fallback is one named helper, `sendLinkWhenCodeCouldNotBeSent`, and
  // Firebase's link request is only called by it, not to complete a code. It
  // goes out quietly — a failure is said on the screen, not also in the
  // console — and a refusal about the account is thrown as itself, so that no
  // second request is made to find out whether the account exists.
  assert.match(authSource, /export async function sendLinkWhenCodeCouldNotBeSent\(email, originalError\)/);
  assert.match(authSource, /await sendPasswordReset\(email, \{ quiet: true \}\)/);
  assert.match(authSource, /if \(isAccountRefusal\(linkError\)\) throw linkError;/);
});

await check('delivery failures have safe server-side diagnostics', () => {
  assert.match(apiSend, /send-reset-code email delivery failed/);
  assert.match(apiSend, /code: error\.code/);
  assert.match(apiSend, /status: error\.status/);
});

await check('Firestore rules lock the reset-OTP collection to the server', () => {
  assert.ok(
    rulesSource.includes('match /passwordResetOtps/{otpId}'),
    'passwordResetOtps match rule is present'
  );
  assert.match(rulesSource, /allow read, write: if false;/);
});

await check('the client never receives or stores a plaintext reset code', () => {
  // No client module imports server OTP code, and the API responses expose only
  // maskedEmail / timing metadata.
  assert.doesNotMatch(authSource, new RegExp("from ['\"].*server/"));
  assert.match(apiSend, /expiresInSeconds/);
  assert.match(apiSend, /cooldownSeconds/);
});

console.log(`\n${passed} password-reset OTP checks passed.`);
