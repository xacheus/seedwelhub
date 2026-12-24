// Password-reset OTP: template, composer, and end-to-end wiring for the Brevo
// code flow (replacing the Firebase link reset).
//
// Verifies the reset template carries the code and never a Firebase action
// link, the composer refuses malformed codes before any send, and the new
// API handlers + screen + Firestore rule form a code-only reset with no
// Firebase link machinery anywhere in the flow.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  buildResetOtpEmail,
} from '../server/resetPasswordTemplate.js';
import {
  composeAndSendResetEmail,
  RESET_EXPIRY_MINUTES,
} from '../server/resetComposer.js';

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

await check('reset screen is a six-digit code UI with no alerts or links', () => {
  assert.match(pageSource, /OTP_LENGTH = 6/);
  assert.match(pageSource, /Reset password with a code/);
  assert.match(pageSource, /six-digit code/);
  assert.match(pageSource, /requestPasswordResetOtp/);
  assert.match(pageSource, /confirmPasswordReset/);
  assert.doesNotMatch(pageSource, /sendPasswordReset\(/);
  assert.doesNotMatch(pageSource, /alert\(/);
  assert.doesNotMatch(pageSource, /window\.open\(/);
  assert.doesNotMatch(pageSource, /location\.href *=/);
});

await check('the reset client helpers post to the code endpoints, never a link', () => {
  assert.match(authSource, /requestPasswordResetOtp/);
  assert.match(authSource, /confirmPasswordReset/);
  assert.match(authSource, /send-reset-code/);
  assert.match(authSource, /confirm-reset/);
  // The new flow must not route through the Firebase link reset.
  assert.doesNotMatch(authSource, /requestPasswordResetOtp[^]*firebaseSendPasswordResetEmail/);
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
