// Email verification OTP: generation, hashing, policy, storage, template, and
// end-to-end wiring for the Brevo code flow (replacing Firebase action links).
//
// The service tests drive a controllable clock and an in-memory store so
// expiry, cooldown, attempt caps, invalidation-on-resend and single-use
// consumption are all exercised deterministically. No network, no Firebase.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  createMemoryOtpStore,
  createOtpService,
  finalizeVerification,
  generateOtpCode,
  hashOtpCode,
  maskEmail,
  OTP_EXPIRY_MS,
  OTP_MAX_ATTEMPTS,
  OTP_MAX_PER_WINDOW,
  OTP_RESEND_COOLDOWN_MS,
  otpSecretFromEnv,
  OtpError,
} from '../server/otpService.js';
import { buildVerificationOtpEmail } from '../server/verificationTemplate.js';
import { composeAndSendOtpEmail } from '../server/verificationComposer.js';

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

console.log('\nCODE GENERATION & HASHING');

await check('codes are exactly six digits from the CSPRNG', () => {
  for (let i = 0; i < 200; i += 1) {
    assert.match(generateOtpCode(), /^\d{6}$/);
  }
  // Leading zeroes are valid codes, not short ones.
  const codes = new Set();
  for (let i = 0; i < 500; i += 1) codes.add(generateOtpCode());
  assert.ok(codes.size > 300, 'codes must not collide pathologically');
});

await check('hashing is deterministic and salt/secret/code-sensitive', () => {
  const base = { code: '123456', salt: 'salt-a', secret: 'secret-a' };
  const h1 = hashOtpCode(base);
  assert.equal(h1, hashOtpCode({ ...base }));
  assert.equal(h1.length, 64, 'sha256 hex');
  assert.notEqual(h1, hashOtpCode({ ...base, salt: 'salt-b' }));
  assert.notEqual(h1, hashOtpCode({ ...base, secret: 'secret-b' }));
  assert.notEqual(h1, hashOtpCode({ ...base, code: '123457' }));
  assert.notEqual(h1, '123456', 'the plaintext must never equal its stored form');
});

await check('the HMAC secret derives from server env only', () => {
  const a = otpSecretFromEnv({ EMAIL_OTP_SECRET: 'explicit-secret' });
  assert.equal(a, 'explicit-secret');
  const b = otpSecretFromEnv({ BREVO_API_KEY: 'xkeysib-1' });
  const c = otpSecretFromEnv({ BREVO_API_KEY: 'xkeysib-1' });
  const d = otpSecretFromEnv({ BREVO_API_KEY: 'xkeysib-2' });
  assert.equal(b, c, 'stable for the same deployment');
  assert.notEqual(b, d);
  assert.notEqual(b, 'xkeysib-1', 'the raw key is never used directly');
});

await check('emails are masked for display', () => {
  assert.equal(maskEmail('chanda@gmail.com'), 'c•••••@gmail.com');
  assert.equal(maskEmail('ab@x.co'), 'a•••@x.co');
  assert.equal(maskEmail(''), '••••••');
  assert.equal(maskEmail('not-an-email'), '••••••');
});

console.log('\nOTP POLICY (issue / verify / expiry / limits)');

function harness({ start = 1_700_000_000_000 } = {}) {
  let t = start;
  const store = createMemoryOtpStore();
  const service = createOtpService({ store, secret: 'test-secret', now: () => t });
  return {
    service,
    store,
    advance(ms) { t += ms; },
    now: () => t,
  };
}

async function expectOtpError(promise, code, extra) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof OtpError, `expected OtpError, got ${error}`);
    assert.equal(error.code, code);
    if (extra) extra(error);
    return error;
  }
  assert.fail(`expected OtpError(${code}) but nothing was thrown`);
}

await check('a fresh code is issued with a 10-minute expiry and stored hashed', async () => {
  const { service, store } = harness();
  const issued = await service.issue({ uid: 'u1', email: 'Chanda@Example.com' });
  assert.match(issued.code, /^\d{6}$/);
  assert.equal(issued.expiresInMinutes, 10);
  assert.equal(OTP_EXPIRY_MS, 10 * 60 * 1000);

  const [doc] = await store.listForUid('u1');
  assert.equal(doc.uid, 'u1');
  assert.equal(doc.email, 'chanda@example.com', 'emails are normalised');
  assert.equal(doc.codeHash.length, 64);
  assert.notEqual(doc.codeHash, issued.code);
  assert.ok(doc.salt && doc.salt.length >= 16);
  assert.equal(doc.invalidated, false);
  assert.equal(doc.consumedAtMs, null);
  assert.equal(JSON.stringify(doc).includes(issued.code), false, 'plaintext must never be stored');
});

await check('the correct code verifies once and can never be reused', async () => {
  const { service } = harness();
  const { code } = await service.issue({ uid: 'u1', email: 'a@b.co' });
  const result = await service.verify({ uid: 'u1', code });
  assert.equal(result.ok, true);
  await expectOtpError(service.verify({ uid: 'u1', code }), 'no-active-code');
});

await check('wrong codes count attempts, and exhaustion kills the code', async () => {
  const { service } = harness();
  const { code } = await service.issue({ uid: 'u1', email: 'a@b.co' });
  const wrong = code === '000000' ? '000001' : '000000';
  for (let i = 1; i < OTP_MAX_ATTEMPTS; i += 1) {
    await expectOtpError(service.verify({ uid: 'u1', code: wrong }), 'invalid-code', (error) => {
      assert.equal(error.attemptsLeft, OTP_MAX_ATTEMPTS - i);
    });
  }
  await expectOtpError(service.verify({ uid: 'u1', code: wrong }), 'too-many-attempts');
  // The real code is now dead too — attempts were exhausted.
  await expectOtpError(service.verify({ uid: 'u1', code }), 'no-active-code');
});

await check('expired codes are refused', async () => {
  const { service, advance } = harness();
  const { code } = await service.issue({ uid: 'u1', email: 'a@b.co' });
  advance(OTP_EXPIRY_MS + 1000);
  await expectOtpError(service.verify({ uid: 'u1', code }), 'code-expired');
});

await check('resending invalidates the previous code — exactly one is valid', async () => {
  const { service, advance } = harness();
  const first = await service.issue({ uid: 'u1', email: 'a@b.co' });
  advance(OTP_RESEND_COOLDOWN_MS + 1000);
  const second = await service.issue({ uid: 'u1', email: 'a@b.co' });
  assert.notEqual(first.code, second.code, 'a new code is minted');
  await expectOtpError(service.verify({ uid: 'u1', code: first.code }), 'no-active-code');
  const result = await service.verify({ uid: 'u1', code: second.code });
  assert.equal(result.ok, true);
});

await check('resends obey a cooldown', async () => {
  const { service, advance } = harness();
  await service.issue({ uid: 'u1', email: 'a@b.co' });
  await expectOtpError(service.issue({ uid: 'u1', email: 'a@b.co' }), 'cooldown', (error) => {
    assert.ok(error.retryIn > 0 && error.retryIn <= 60);
  });
  advance(OTP_RESEND_COOLDOWN_MS + 1000);
  await service.issue({ uid: 'u1', email: 'a@b.co' });
});

await check('issuing is rate-limited per account inside the window', async () => {
  const { service, advance } = harness();
  for (let i = 0; i < OTP_MAX_PER_WINDOW; i += 1) {
    await service.issue({ uid: 'u1', email: 'a@b.co' });
    advance(OTP_RESEND_COOLDOWN_MS + 1000);
  }
  await expectOtpError(service.issue({ uid: 'u1', email: 'a@b.co' }), 'rate-limited', (error) => {
    assert.ok(error.retryIn > 0);
  });
  // Other accounts are unaffected.
  await service.issue({ uid: 'u2', email: 'c@d.co' });
});

await check('garbage submissions never consume attempts or crash', async () => {
  const { service } = harness();
  const { code } = await service.issue({ uid: 'u1', email: 'a@b.co' });
  for (const bad of ['abc', '12345', '1234567', '', null, '  ', '12 34 56']) {
    await expectOtpError(service.verify({ uid: 'u1', code: bad }), 'invalid-format');
  }
  await expectOtpError(service.verify({ uid: 'u9', code }), 'no-active-code');
  const result = await service.verify({ uid: 'u1', code });
  assert.equal(result.ok, true);
});

await check('concurrent duplicate submissions succeed exactly once', async () => {
  const { service } = harness();
  const { code } = await service.issue({ uid: 'u1', email: 'a@b.co' });
  const results = await Promise.allSettled([
    service.verify({ uid: 'u1', code }),
    service.verify({ uid: 'u1', code }),
    service.verify({ uid: 'u1', code }),
  ]);
  const wins = results.filter((r) => r.status === 'fulfilled');
  assert.equal(wins.length, 1, 'only one submission may consume the code');
  for (const loss of results.filter((r) => r.status === 'rejected')) {
    assert.ok(loss.reason instanceof OtpError);
  }
});

console.log('\nACCOUNT FLIP (Firebase Auth is the source of truth)');

await check('finalizeVerification sets emailVerified on the auth record first', async () => {
  const order = [];
  const adminAuth = {
    async updateUser(uid, data) {
      order.push(['auth', uid, data]);
    },
  };
  const db = {
    collection(name) {
      assert.equal(name, 'users');
      return {
        doc(uid) {
          return {
            async set(data, options) {
              order.push(['db', uid, data, options]);
            },
          };
        },
      };
    },
  };
  const result = await finalizeVerification({ uid: 'u1', adminAuth, db });
  assert.equal(result.emailVerified, true);
  assert.deepEqual(order[0], ['auth', 'u1', { emailVerified: true }]);
  assert.equal(order[1][0], 'db');
  assert.equal(order[1][1], 'u1');
  assert.equal(order[1][2].emailVerified, true);
  assert.deepEqual(order[1][3], { merge: true });
});

await check('a profile-mirror write failure does not undo a completed flip', async () => {
  const adminAuth = { async updateUser() {} };
  const db = {
    collection() {
      return { doc() { return { async set() { throw new Error('firestore down'); } }; } };
    },
  };
  const result = await finalizeVerification({ uid: 'u1', adminAuth, db });
  assert.equal(result.emailVerified, true);
});

await check('an auth-record failure blocks the confirmation', async () => {
  const adminAuth = {
    async updateUser() {
      throw new Error('auth unavailable');
    },
  };
  const db = { collection() { return { doc() { return { async set() {} }; } }; } };
  await assert.rejects(() => finalizeVerification({ uid: 'u1', adminAuth, db }), /auth unavailable/);
});

console.log('\nTEMPLATE & COMPOSER (branded, code-only, no links)');

await check('composer puts the code in the mail and returns no code', async () => {
  const sent = [];
  const result = await composeAndSendOtpEmail({
    email: 'buyer@example.com',
    displayName: 'Chanda',
    code: '135790',
    sendEmail: async (mail) => {
      sent.push(mail);
      return { messageId: 'm1' };
    },
  });
  assert.equal(result.messageId, 'm1');
  assert.equal(sent[0].subject, 'Your SeedwelHub Verification Code');
  assert.ok(sent[0].htmlContent.includes('135790'));
  assert.ok(sent[0].textContent.includes('135790'));
  assert.equal(JSON.stringify(result).includes('135790'), false);
});

await check('composer refuses malformed codes before any send', async () => {
  let delivered = 0;
  await assert.rejects(
    () => composeAndSendOtpEmail({ email: 'a@b.co', code: '12ab', sendEmail: async () => { delivered += 1; return {}; } }),
    /six-digit code/
  );
  assert.equal(delivered, 0);
});

await check('template rounds out the professional email requirements', () => {
  const mail = buildVerificationOtpEmail({ name: 'N', email: 'n@e.com', code: '246801', expiresInMinutes: 10 });
  assert.equal(mail.subject, 'Your SeedwelHub Verification Code');
  assert.match(mail.textContent, /Welcome to Seedwel Hub! Thank you for creating your account\./);
  assert.match(mail.textContent, /enter the verification code below/i);
  assert.match(mail.textContent, /Keep this code private/i);
  assert.match(mail.textContent, /expires in 10 minutes/i);
  assert.match(mail.textContent, /admin@xacheus\.com/);
  assert.ok(mail.htmlContent.includes('246801'));
});

console.log('\nWIRING (static): handlers, screens, rules');

const apiSend = await read('api/send-verification.js');
const apiVerify = await read('api/verify-code.js');
const authSource = await read('src/firebase/auth.js');
const registerSource = await read('src/pages/RegisterPage.jsx');
const verifyPageSource = await read('src/pages/VerifyEmailPage.jsx');
const rulesSource = await read('firestore.rules');

await check('send endpoint issues hashed codes through the OTP service', () => {
  assert.match(apiSend, /createOtpService/);
  assert.match(apiSend, /createFirestoreOtpStore/);
  assert.match(apiSend, /otpSecretFromEnv/);
  assert.match(apiSend, /sendOtpEmailForUser/);
  assert.match(apiSend, /maskedEmail/);
  // No Firebase link machinery anywhere in the flow.
  for (const source of [apiSend, apiVerify, authSource]) {
    assert.doesNotMatch(source, /generateEmailVerificationLink/);
    assert.doesNotMatch(source, /sendEmailVerification\(/);
    assert.doesNotMatch(source, /applyActionCode\(/);
    assert.doesNotMatch(source, /actionCodeSettings/);
  }
});

await check('verify endpoint flips Firebase Auth server-side only', () => {
  assert.match(apiVerify, /verifyCaller/);
  assert.match(apiVerify, /service\.verify/);
  assert.match(apiVerify, /finalizeVerification/);
  assert.match(apiVerify, /already-verified/);
  // The success response is only produced after finalizeVerification (the
  // header comment may mention the flag earlier — look after the call).
  const finalizeIdx = apiVerify.indexOf('finalizeVerification(');
  const successIdx = apiVerify.indexOf('emailVerified: true', finalizeIdx + 1);
  assert.ok(finalizeIdx > 0 && successIdx > finalizeIdx);
});

await check('registration sends the code only after the account exists', () => {
  const createIdx = registerSource.indexOf('createUser(');
  const sendIdx = registerSource.indexOf('requestVerificationOtp(');
  assert.ok(createIdx >= 0 && sendIdx > createIdx, 'code send must follow account creation');
  assert.match(registerSource, /verify-email/);
  assert.doesNotMatch(registerSource, /alert\(/);
});

await check('the verification screen is a six-digit OTP UI with no alerts or links', () => {
  assert.match(verifyPageSource, /OTP_LENGTH = 6/);
  assert.match(verifyPageSource, /Verify your email address/);
  assert.match(verifyPageSource, /six-digit verification code/);
  assert.match(verifyPageSource, /Resend Code/);
  assert.match(verifyPageSource, /Resend code in/);
  assert.match(verifyPageSource, /verifyVerificationOtp/);
  assert.match(verifyPageSource, /requestVerificationOtp/);
  assert.doesNotMatch(verifyPageSource, /alert\(/);
  assert.doesNotMatch(verifyPageSource, /window\.open\(/);
  assert.doesNotMatch(verifyPageSource, /location\.href *=/);
});

await check('Firestore rules lock the OTP collection to the server', () => {
  assert.match(rulesSource, /match \/emailOtps\/\{otpId\}/);
  assert.match(rulesSource, /allow read, write: if false;/);
});

await check('the client never receives or stores a plaintext code', () => {
  // No client module may import server OTP code, and the API responses expose
  // only maskedEmail / timing metadata.
  assert.doesNotMatch(authSource, /from ['"].*server\//);
  assert.match(apiSend, /expiresInSeconds/);
  assert.match(apiSend, /cooldownSeconds/);
  assert.equal((apiSend.match(/code: issued\.code/) || []).length, 1, 'code goes to the email only');
});

console.log(`\n${passed} email-OTP checks passed.`);
