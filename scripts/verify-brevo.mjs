import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import {
  BREVO_ENDPOINT,
  EmailDeliveryError,
  brevoConfigFromEnv,
  isBrevoConfigured,
  sendTransactionalEmail,
} from '../server/brevo.js';
import { buildVerificationEmail } from '../server/verificationTemplate.js';
import { composeAndSendVerification } from '../server/verificationComposer.js';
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

console.log('\nVERIFICATION EMAIL TEMPLATE');

const LINK = 'https://phiko-trading.firebaseapp.com/__/auth/action?mode=verifyEmail&oobCode=ABC123&continueUrl=https%3A%2F%2Fseedwelhub.vercel.app%2Fverify-email';

await check('builds a branded, single-column message with the action link', () => {
  const mail = buildVerificationEmail({ name: 'Chanda Mwale', email: 'chanda@example.com', link: LINK });
  assert.equal(mail.subject, 'Verify your Seedwel Hub email address');
  assert.match(mail.htmlContent, /Seedwel Hub/);
  assert.match(mail.htmlContent, /Buy\. Sell\. Manage\. Grow\./);
  // HTML escapes the ampersands in the href; clients decode them on click.
  const escapedLink = LINK.replaceAll('&', '&amp;');
  assert.ok(
    mail.htmlContent.includes(escapedLink),
    'the action link must appear in the HTML with escaped ampersands'
  );
  assert.match(mail.htmlContent, /#22a53d/i);
  assert.match(mail.textContent, /chanda@example\.com/);
  // The plain-text part keeps the raw link so a text-only client can use it.
  assert.ok(mail.textContent.includes(LINK), 'plain text must carry the raw link');
});

await check('has no tracking pixel or remote script (prefetch would burn the code)', () => {
  const mail = buildVerificationEmail({ name: 'A', email: 'a@b.co', link: LINK });
  assert.doesNotMatch(mail.htmlContent, /<script/i);
  assert.doesNotMatch(mail.htmlContent, /width="1"|height="1"/i);
  // The only image is the public logo.
  const images = mail.htmlContent.match(/<img\b/gi) || [];
  assert.equal(images.length, 1);
});

await check('escapes user-supplied values', () => {
  const mail = buildVerificationEmail({
    name: '<script>alert(1)</script>',
    email: 'a<b>@example.com',
    link: LINK,
  });
  assert.doesNotMatch(mail.htmlContent, /<script>alert/);
  assert.match(mail.htmlContent, /&lt;script&gt;/);
  assert.match(mail.htmlContent, /a&lt;b&gt;@example\.com/);
});

await check('refuses a non-HTTPS action link', () => {
  assert.throws(
    () => buildVerificationEmail({ email: 'a@b.co', link: 'http://insecure.example/action' }),
    /HTTPS verification link/
  );
});

console.log('\nVERIFICATION ORCHESTRATION (generate → build → deliver)');

const ACTION_LINK =
  'https://phiko-trading.firebaseapp.com/__/auth/action?mode=verifyEmail&oobCode=ABC123';

await check('generates the Firebase link first, then delivers the branded mail', async () => {
  const generated = [];
  const sent = [];
  const result = await composeAndSendVerification({
    email: 'buyer@example.com',
    displayName: 'Chanda Mwale',
    generateLink: async (email) => {
      generated.push(email);
      return ACTION_LINK;
    },
    sendEmail: async (mail) => {
      sent.push(mail);
      return { messageId: '<id@brevo>' };
    },
  });

  assert.deepEqual(generated, ['buyer@example.com']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'buyer@example.com');
  assert.equal(sent[0].subject, 'Verify your Seedwel Hub email address');
  assert.ok(sent[0].htmlContent.includes(ACTION_LINK.replaceAll('&', '&amp;')));
  assert.ok(sent[0].textContent.includes(ACTION_LINK));
  assert.equal(result.sent, true);
  assert.equal(result.messageId, '<id@brevo>');
});

await check('does not send anything when Firebase refuses to mint a link', async () => {
  let delivered = 0;
  await assert.rejects(
    () =>
      composeAndSendVerification({
        email: 'gone@example.com',
        generateLink: async () => {
          throw Object.assign(new Error('no user record'), { code: 'auth/user-not-found' });
        },
        sendEmail: async () => {
          delivered += 1;
          return {};
        },
      }),
    /no user record/
  );
  assert.equal(delivered, 0, 'no provider quota should be spent');
});

await check('the generated link is never returned to the caller', async () => {
  const result = await composeAndSendVerification({
    email: 'buyer@example.com',
    generateLink: async () => ACTION_LINK,
    sendEmail: async () => ({ messageId: null }),
  });
  assert.equal(JSON.stringify(result).includes('oobCode'), false);
  assert.deepEqual(Object.keys(result).sort(), ['messageId', 'sent']);
});

await check('a delivery failure propagates so the endpoint can report 502', async () => {
  await assert.rejects(
    () =>
      composeAndSendVerification({
        email: 'buyer@example.com',
        generateLink: async () => ACTION_LINK,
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

console.log('\nWIRING (static)');

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const apiSource = await read('api/send-verification.js');
const authSource = await read('src/firebase/auth.js');

await check('the endpoint authenticates the caller and throttles resends', () => {
  assert.match(apiSource, /verifyIdToken/);
  assert.match(apiSource, /Bearer/);
  assert.match(apiSource, /SEND_COOLDOWN_MS/);
  assert.match(apiSource, /401/);
  assert.match(apiSource, /429/);
});

await check('an unconfigured deployment tells the client to fall back', () => {
  assert.match(apiSource, /configured: false/);
  assert.match(apiSource, /501/);
});

await check('the endpoint never returns the link or the API key', () => {
  assert.doesNotMatch(apiSource, /JSON\.stringify\([^)]*apiKey/);
  assert.doesNotMatch(apiSource, /res(ponse)?\.json\(\s*link/);
  assert.match(apiSource, /via: 'brevo'/);
});

await check('the client tries Brevo first and falls back to Firebase', () => {
  assert.match(authSource, /api\/send-verification/);
  assert.match(authSource, /fallback/);
  assert.match(authSource, /sendEmailVerification\(/);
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
