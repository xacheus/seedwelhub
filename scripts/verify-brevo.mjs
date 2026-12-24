import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import {
  BREVO_ENDPOINT,
  EmailDeliveryError,
  brevoConfigFromEnv,
  isBrevoConfigured,
  sendTransactionalEmail,
} from '../server/brevo.js';
import { buildVerificationOtpEmail } from '../server/verificationTemplate.js';
import { composeAndSendOtpEmail } from '../server/verificationComposer.js';
import {
  DEFAULT_CONTINUE_URL,
  continueUrlFromEnv,
  resolveCorsOrigin,
} from '../server/settings.js';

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

const CONFIG = {
  apiKey: 'xkeysib-test-key',
  senderEmail: 'no-reply@seedwelhub.com',
  senderName: 'Seedwel Hub',
};
const MAIL = {
  to: 'buyer@example.com',
  subject: 'Verify your Seedwel Hub email address',
  htmlContent: '<p>hi</p>',
  textContent: 'hi',
};

function fakeFetch(response = { ok: true, status: 201, json: async () => ({ messageId: '<abc@brevo>' }) }) {
  const calls = [];
  const impl = async (url, init) => {
    calls.push({ url, init });
    return {
      ...response,
      text: response.text || (async () => ''),
    };
  };
  return { impl, calls };
}

console.log('\nBREVO TRANSACTIONAL EMAIL');

await check('the provider is considered unconfigured without a key or sender', () => {
  assert.equal(isBrevoConfigured({}), false);
  assert.equal(isBrevoConfigured({ apiKey: 'k' }), false);
  assert.equal(isBrevoConfigured({ senderEmail: 'a@b.c' }), false);
  assert.equal(isBrevoConfigured(CONFIG), true);
  assert.equal(brevoConfigFromEnv({}).senderName, 'Seedwel Hub');
});

await check('sends to the Brevo transactional endpoint with the key in a header only', async () => {
  const { impl, calls } = fakeFetch();
  const result = await sendTransactionalEmail({ config: CONFIG, ...MAIL, fetchImpl: impl });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, BREVO_ENDPOINT);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers['api-key'], CONFIG.apiKey);
  // The secret must never travel in the URL or the body.
  assert.doesNotMatch(calls[0].url, /xkeysib-test-key/);
  assert.doesNotMatch(calls[0].init.body, /xkeysib-test-key/);

  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.sender.email, CONFIG.senderEmail);
  assert.equal(body.sender.name, 'Seedwel Hub');
  assert.deepEqual(body.to, [{ email: MAIL.to }]);
  assert.equal(body.subject, MAIL.subject);
  assert.equal(body.htmlContent, MAIL.htmlContent);
  assert.equal(body.textContent, MAIL.textContent);
  assert.equal(result.messageId, '<abc@brevo>');
});

await check('refuses to send without configuration instead of throwing a secret-bearing error', async () => {
  await assert.rejects(
    () => sendTransactionalEmail({ config: {}, ...MAIL, fetchImpl: fakeFetch().impl }),
    (error) => error instanceof EmailDeliveryError && error.code === 'not-configured'
  );
});

await check('rejects a missing recipient before calling the provider', async () => {
  const { impl, calls } = fakeFetch();
  await assert.rejects(
    () => sendTransactionalEmail({ config: CONFIG, ...MAIL, to: '', fetchImpl: impl }),
    (error) => error.code === 'invalid-recipient'
  );
  assert.equal(calls.length, 0);
});

await check('maps a provider 429 to a rate-limit code', async () => {
  const { impl } = fakeFetch({ ok: false, status: 429, statusText: 'Too Many Requests' });
  await assert.rejects(
    () => sendTransactionalEmail({ config: CONFIG, ...MAIL, fetchImpl: impl }),
    (error) => error instanceof EmailDeliveryError && error.code === 'rate-limited' && error.status === 429
  );
});

await check('maps a provider rejection without leaking the API key', async () => {
  const { impl } = fakeFetch({ ok: false, status: 400, text: async () => 'invalid sender' });
  await assert.rejects(
    () => sendTransactionalEmail({ config: CONFIG, ...MAIL, fetchImpl: impl }),
    (error) => {
      assert.equal(error.code, 'rejected');
      assert.equal(error.status, 400);
      assert.doesNotMatch(error.message, /xkeysib-test-key/);
      return true;
    }
  );
});

await check('treats a network failure as retryable and hides the transport error', async () => {
  const impl = async () => {
    throw new Error('connect ECONNREFUSED api-key=xkeysib-test-key');
  };
  await assert.rejects(
    () => sendTransactionalEmail({ config: CONFIG, ...MAIL, fetchImpl: impl }),
    (error) => {
      assert.equal(error.code, 'unreachable');
      assert.doesNotMatch(error.message, /xkeysib/);
      return true;
    }
  );
});

console.log('\nVERIFICATION OTP EMAIL TEMPLATE');

const OTP_CODE = '481516';

await check('builds a branded, single-column message with the six-digit code', () => {
  const mail = buildVerificationOtpEmail({ name: 'Chanda Mwale', email: 'chanda@example.com', code: OTP_CODE });
  assert.equal(mail.subject, 'Your SeedwelHub Verification Code');
  assert.match(mail.htmlContent, /Seedwel Hub/);
  assert.match(mail.htmlContent, /Buy\. Sell\. Manage\. Grow\./);
  assert.ok(mail.htmlContent.includes(OTP_CODE), 'the code must appear in the HTML');
  assert.ok(mail.textContent.includes(`Verification code: ${OTP_CODE}`), 'plain text must carry the code');
  assert.match(mail.htmlContent, /#22a53d/i);
  assert.match(mail.textContent, /chanda@example\.com/);
  assert.match(mail.htmlContent, /expires in\s*<strong>10 minutes<\/strong>|expires in[\s\S]{0,80}10 minutes/i);
  assert.match(mail.textContent, /expires in 10 minutes/i);
});

await check('carries the security notice and support contact', () => {
  const mail = buildVerificationOtpEmail({ name: 'A', email: 'a@b.co', code: OTP_CODE });
  assert.match(mail.textContent, /never ask/i);
  assert.match(mail.htmlContent, /never ask/i);
  assert.match(mail.textContent, /admin@xacheus\.com/);
  assert.match(mail.htmlContent, /mailto:admin@xacheus\.com/);
});

await check('never carries a Firebase verification link', () => {
  const mail = buildVerificationOtpEmail({ name: 'A', email: 'a@b.co', code: OTP_CODE });
  for (const part of [mail.htmlContent, mail.textContent, mail.subject]) {
    assert.doesNotMatch(part, /oobCode/i);
    assert.doesNotMatch(part, /mode=verifyEmail/i);
    assert.doesNotMatch(part, /auth\/action/i);
    assert.doesNotMatch(part, /continueUrl/i);
    assert.doesNotMatch(part, /handleCodeInApp/i);
  }
  // The only clickable destinations are the public site and a support mailto.
  for (const href of mail.htmlContent.matchAll(/href="([^"]+)"/g)) {
    assert.ok(
      href[1] === 'https://seedwelhub.vercel.app' || href[1].startsWith('mailto:'),
      `unexpected link in verification mail: ${href[1]}`
    );
  }
});

await check('has no tracking pixel or remote script (prefetch would burn the code)', () => {
  const mail = buildVerificationOtpEmail({ name: 'A', email: 'a@b.co', code: OTP_CODE });
  assert.doesNotMatch(mail.htmlContent, /<script/i);
  assert.doesNotMatch(mail.htmlContent, /width="1"|height="1"/i);
  const images = mail.htmlContent.match(/<img\b/gi) || [];
  assert.equal(images.length, 1);
});

await check('escapes user-supplied values', () => {
  const mail = buildVerificationOtpEmail({
    name: '<script>alert(1)</script>',
    email: 'a<b>@example.com',
    code: OTP_CODE,
  });
  assert.doesNotMatch(mail.htmlContent, /<script>alert/);
  assert.match(mail.htmlContent, /&lt;script&gt;/);
  assert.match(mail.htmlContent, /a&lt;b&gt;@example\.com/);
});

await check('refuses anything that is not a six-digit code', () => {
  for (const bad of ['12345', '1234567', 'abcdef', '', null, '12 34 56']) {
    assert.throws(
      () => buildVerificationOtpEmail({ email: 'a@b.co', code: bad }),
      /six-digit code/,
      `accepted ${JSON.stringify(bad)}`
    );
  }
});

console.log('\nVERIFICATION OTP ORCHESTRATION (build → deliver)');

await check('composes the branded mail and delivers it to the sender', async () => {
  const sent = [];
  const result = await composeAndSendOtpEmail({
    email: 'buyer@example.com',
    displayName: 'Chanda Mwale',
    code: OTP_CODE,
    sendEmail: async (mail) => {
      sent.push(mail);
      return { messageId: '<id@brevo>' };
    },
  });

  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'buyer@example.com');
  assert.equal(sent[0].subject, 'Your SeedwelHub Verification Code');
  assert.ok(sent[0].htmlContent.includes(OTP_CODE));
  assert.ok(sent[0].textContent.includes(OTP_CODE));
  assert.equal(result.sent, true);
  assert.equal(result.messageId, '<id@brevo>');
});

await check('the composer result never echoes the code', async () => {
  const result = await composeAndSendOtpEmail({
    email: 'buyer@example.com',
    code: OTP_CODE,
    sendEmail: async () => ({ messageId: null }),
  });
  assert.equal(JSON.stringify(result).includes(OTP_CODE), false);
  assert.deepEqual(Object.keys(result).sort(), ['messageId', 'sent']);
});

await check('a delivery failure propagates so the endpoint can report 502', async () => {
  await assert.rejects(
    () =>
      composeAndSendOtpEmail({
        email: 'buyer@example.com',
        code: OTP_CODE,
        sendEmail: async () => {
          throw new EmailDeliveryError('Brevo rejected the message', { status: 400, code: 'rejected' });
        },
      }),
    (error) => error instanceof EmailDeliveryError && error.status === 400
  );
});

console.log('\nSERVER SETTINGS');

await check('the continue URL always stays on HTTPS', () => {
  assert.equal(continueUrlFromEnv({}), DEFAULT_CONTINUE_URL);
  assert.equal(continueUrlFromEnv({ VERIFICATION_CONTINUE_URL: 'http://evil.example' }), DEFAULT_CONTINUE_URL);
  assert.equal(continueUrlFromEnv({ VERIFICATION_CONTINUE_URL: 'not a url' }), DEFAULT_CONTINUE_URL);
  assert.equal(
    continueUrlFromEnv({ VERIFICATION_CONTINUE_URL: 'https://seedwelhub.com/verify-email' }),
    'https://seedwelhub.com/verify-email'
  );
});

await check('CORS allows the Capacitor origin and configured sites only', () => {
  const env = { APP_ALLOWED_ORIGINS: 'https://seedwelhub.vercel.app, https://seedwelhub.com' };
  assert.equal(resolveCorsOrigin('https://localhost', env), 'https://localhost');
  assert.equal(resolveCorsOrigin('https://seedwelhub.vercel.app', env), 'https://seedwelhub.vercel.app');
  assert.equal(resolveCorsOrigin('https://evil.example', env), null);
  assert.equal(resolveCorsOrigin(undefined, env), null);
});

await check('verification endpoints answer CORS preflight without failing', async () => {
  const handlers = [
    (await import('../api/send-verification.js')).default,
    (await import('../api/verify-code.js')).default,
  ];

  for (const handler of handlers) {
    const headers = {};
    const response = {
      statusCode: 0,
      setHeader(name, value) { headers[name] = value; },
      end(body = '') { this.body = body; },
    };
    await handler(
      { method: 'OPTIONS', headers: { origin: 'https://localhost' } },
      response
    );
    assert.equal(response.statusCode, 204);
    assert.equal(headers['Access-Control-Allow-Origin'], 'https://localhost');
  }
});

console.log('\nWIRING (static)');

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const apiSource = await read('api/send-verification.js');
const authSource = await read('src/firebase/auth.js');

await check('the endpoint authenticates the caller and throttles resends', () => {
  assert.match(apiSource, /verifyCaller/);
  assert.match(apiSource, /getAdminAuth/);
  assert.match(apiSource, /SEND_COOLDOWN_MS/);
  assert.match(apiSource, /401/);
  assert.match(apiSource, /429/);
});

await check('an unconfigured deployment answers 501 configured:false', () => {
  assert.match(apiSource, /configured: false/);
  assert.match(apiSource, /501/);
});

await check('the endpoint never returns the code or the API key', () => {
  assert.doesNotMatch(apiSource, /JSON\.stringify\([^)]*apiKey/);
  // The plaintext code is handed to the email sender exactly once and is part
  // of no JSON response.
  assert.match(apiSource, /code: issued\.code/);
  assert.equal((apiSource.match(/issued\.code/g) || []).length, 1);
  assert.doesNotMatch(apiSource, /sendJson\(response, 200, \{[^}]*\bcode\b/);
  assert.match(apiSource, /via: 'brevo'/);
});

await check('the client uses only the server-side code flow (no Firebase links)', () => {
  assert.match(authSource, /api\/send-verification/);
  assert.match(authSource, /api\/verify-code/);
  assert.match(authSource, /requestVerificationOtp/);
  assert.match(authSource, /verifyVerificationOtp/);
  assert.doesNotMatch(authSource, /sendEmailVerification\(/);
  assert.doesNotMatch(authSource, /applyActionCode\(/);
  assert.match(authSource, /APP_ORIGIN/);
});

await check('no secret or server module ever reaches the browser bundle', async () => {
  const dirs = ['src'];
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(new URL(`../${dir}`, import.meta.url), { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const next = `${dir}/${entry.name}`;
      if (entry.isDirectory()) await walk(next);
      else if (/\.(js|jsx|mjs)$/.test(entry.name)) files.push(next);
    }
  };
  for (const dir of dirs) await walk(dir);
  assert.ok(files.length > 50, 'expected to scan the whole src tree');

  for (const file of files) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /BREVO_API_KEY/, `${file} references the Brevo key`);
    assert.doesNotMatch(source, /FIREBASE_SERVICE_ACCOUNT|FIREBASE_PRIVATE_KEY/, `${file} references Admin credentials`);
    assert.doesNotMatch(source, /from ['"]firebase-admin/, `${file} imports firebase-admin`);
    assert.doesNotMatch(source, /from ['"].*\/server\//, `${file} imports server code`);
  }
});

console.log(`\n${passed} Brevo/verification checks passed.`);
