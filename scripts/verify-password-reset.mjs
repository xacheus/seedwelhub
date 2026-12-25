// Password reset: sending the email, explaining the outcome, using the link.
//
// Why this suite exists: "Send Password Reset Email" on /settings?tab=password
// showed "Could not send reset email." — one hardcoded sentence — for every
// failure on every device, and the request itself carried a continuation URL
// built from `window.location.origin`, which Firebase refuses on any host that
// is not an Authorized domain. These checks pin the replacement rules down so
// the defect cannot come back:
//
//   * the request is a pure function of the email address (no host, no device);
//   * a refused continuation URL costs exactly one retry and nothing else;
//   * every failure is described in plain language, never as a dead end;
//   * a reset link lands on the one screen that redeems its code;
//   * each screen shows the outcome instead of swallowing it.
//
// No network, no Firebase project, no browser.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { APP_ORIGIN } from '../src/utils/constants.js';
import { AUTH_ERROR_MESSAGES, GENERIC_AUTH_MESSAGE, KNOWN_AUTH_ERROR_CODES } from '../src/utils/authErrors.js';
import {
  buildPasswordResetRequest,
  CONTINUE_URL_ERROR_CODES,
  describePasswordResetError,
  hasFinishedReset,
  hasPasswordResetCode,
  isActionCodeError,
  isPasswordResetCompletion,
  isPlausibleEmail,
  isRetryableResetFailure,
  PASSWORD_RESET_ROUTE,
  PASSWORD_RESET_SPAM_HINT,
  appUrl,
  authActionRouteFor,
  passwordResetContinueUrl,
  passwordResetSentMessage,
  requestPasswordResetEmail,
  RESET_COOLDOWN_SECONDS,
  RESET_ERROR_MESSAGES,
  RESET_PASSWORD_PAGE,
  resetActionContinueUrl,
  resetFailureInfo,
  resetPasswordRouteFor,
  RESET_DONE_NOTICE_MS,
  RESET_KEPT_OTHER_SESSION_MESSAGE,
  announcePasswordResetDone,
  forgetFinishedReset,
  shouldRetryWithoutContinueUrl,
  takeFinishedResetMessage,
  withoutResetCompletion,
} from '../src/utils/passwordReset.js';
import {
  deliverPasswordResetEmail,
  federatedProviderLabel,
  noPasswordError,
  providerIdsOf,
} from '../src/utils/passwordResetTransport.js';
import { getAuthActionSettings } from '../src/utils/authEmailLinks.js';
import { routeFromAppUrl } from '../src/utils/deepLinks.js';

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e && e.message ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const passwordResetSource = readFileSync(new URL('../src/utils/passwordReset.js', import.meta.url), 'utf8');
const authErrorSource = readFileSync(new URL('../src/utils/authErrors.js', import.meta.url), 'utf8');
const err = (code, message = '') => Object.assign(new Error(message || code), { code });
const context = { projectId: 'phiko-trading', hostname: 'seedwelhub.vercel.app', origin: APP_ORIGIN };

// The answer of this app's own mail route, as a sender that gives it. (It is
// defined here, above the checks, because the checks below use it.)
const RETRY_ANSWER = Object.freeze({ oobCode: '  the-link-code  ' });

// A sender that answers as this app's own mail route does (see `oobCode`).
// Its answer is `RETRY_ANSWER`, a constant of this suite. (The sender, the
// refusing sender and `transport` below are plain functions that return a
// promise, for the reason given at `transport`.)
function answerLater() {
  return async function sendAsTheMailRouteDoes() {
    return RETRY_ANSWER;
  };
}

// The refusal of the return URL, as the first sender of a retry: it refuses,
// every time.
function refusalMadeInTheCaller() {
  try {
    throw err('auth/invalid-continue-uri');
  } catch (refusal) {
    return Promise.reject(refusal);
  }
}

// A sender that always fails with `failure`.
function refusing(failure) {
  return async function refuse() {
    throw failure;
  };
}

// A send function that records what it was given and fails on demand. It is a
// plain function that returns a promise. (Why: a sender made by a helper that
// returns an `async` function was seen, in this suite, to answer with the
// function itself instead of being called — see the note on `answerLater`.)
function transport(plan = {}) {
  const calls = [];
  // A sender of this transport. (Its first statement is an `await`: see the
  // note on `answerLater` for why every sender here has one.)
  const run = (label, failure) => {
    return async function sendAndRecord(email, settings) {
      await undefined;
      calls.push({ label, email, settings: settings === undefined ? null : settings });
      if (failure) throw failure;
    };
  };
  return {
    calls,
    send: run('send', plan.send),
    fallbackSend: run('fallback', plan.fallbackSend),
  };
}

console.log('\nTHE REQUEST IS A FUNCTION OF THE EMAIL ADDRESS ALONE');

await check('a valid address is normalised and returned with the canonical return URL', () => {
  const request = buildPasswordResetRequest('  Chanda.Mwansa@Example.COM ');
  assert.equal(request.ok, true);
  assert.equal(request.email, 'chanda.mwansa@example.com');
  assert.deepEqual(request.actionCodeSettings, { url: `${APP_ORIGIN}${PASSWORD_RESET_ROUTE}` });
});

await check('the same address always produces byte-for-byte the same request', () => {
  const first = buildPasswordResetRequest('a@b.co');
  for (let i = 0; i < 5; i += 1) assert.deepEqual(buildPasswordResetRequest(' A@B.co '), first);
});

const appUrlOf = (path) => appUrl(path, APP_ORIGIN);

await check('nothing in the request depends on the host the page is served from', () => {
  const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  for (const file of ['src/utils/passwordReset.js', 'src/utils/passwordResetTransport.js']) {
    const code = source(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /window\./, `${file} must not touch window`);
    assert.doesNotMatch(code, /localStorage|sessionStorage/, `${file} must not read storage`);
    assert.doesNotMatch(code, /navigator\.|userAgent/, `${file} must not sniff the device`);
  }
});

await check('a non-HTTPS or malformed origin is never used for the return URL', () => {
  const canonical = `${APP_ORIGIN}${PASSWORD_RESET_ROUTE}`;
  for (const origin of [
    undefined,
    null,
    '',
    'not a url',
    'http://seedwelhub.vercel.app',
    'javascript:alert(1)',
    'data:text/html,hi',
    'seedwelhub://localhost',
    'capacitor://localhost',
    '//evil.example',
  ]) {
    assert.equal(passwordResetContinueUrl(origin), canonical, `origin ${String(origin)} must fall back`);
  }
  // A local dev server and an explicit HTTPS override are honoured, with the
  // same path — the request shape is identical in every case.
  assert.equal(passwordResetContinueUrl('http://localhost:5173'), `http://localhost:5173${PASSWORD_RESET_ROUTE}`);
  assert.equal(passwordResetContinueUrl('https://preview-abc.vercel.app/x/y'), `https://preview-abc.vercel.app${PASSWORD_RESET_ROUTE}`);
  assert.equal(resetActionContinueUrl('capacitor://localhost'), `${APP_ORIGIN}${RESET_PASSWORD_PAGE}`);
  assert.equal(resetActionContinueUrl('http://127.0.0.1:4173'), `http://127.0.0.1:4173${RESET_PASSWORD_PAGE}`);
});

await check('a path can never leave the origin it is joined to', () => {
  assert.equal(appUrlOf('/x'), `${APP_ORIGIN}/x`);
  for (const bad of ['//evil.example/x', `/${String.fromCharCode(92)}evil.example`, 'https://evil.example/x', 'x', '', null, undefined, 42]) {
    assert.equal(appUrlOf(bad), `${APP_ORIGIN}/`, `path ${String(bad)} must resolve to the app root`);
  }
});

await check('an implausible address is refused on the device, before any network call', async () => {
  for (const bad of ['', '   ', 'no-at-sign', 'a@b', 'a b@c.co', `${'x'.repeat(250)}@b.co`, null, undefined]) {
    const request = buildPasswordResetRequest(bad);
    assert.equal(request.ok, false);
    assert.match(request.code, /^auth\/(invalid|missing)-email$/);
    const t = transport();
    await assert.rejects(
      () => requestPasswordResetEmail({ email: bad, send: t.send, fallbackSend: t.fallbackSend }),
      (error) => {
        assert.equal(error.passwordReset.kindOfFailure, 'invalid-address');
        assert.ok(error.passwordReset.message.length > 10);
        return true;
      }
    );
    assert.equal(t.calls.length, 0, 'nothing may be sent for an invalid address');
  }
  assert.equal(isPlausibleEmail('chanda@example.co.zm'), true);
  assert.equal(isPlausibleEmail('chanda@example'), false);
});

console.log('\nDELIVERY: ONE REQUEST, AT MOST ONE SAFE RETRY');

await check('a successful request is reported with the destination and how it went', async () => {
  const t = transport();
  const result = await requestPasswordResetEmail({ email: 'Chanda@Example.com', send: t.send, fallbackSend: t.fallbackSend });
  assert.deepEqual(result, {
    sent: true,
    email: 'chanda@example.com',
    retried: false,
    via: 'continue-url',
    message: passwordResetSentMessage('chanda@example.com'),
  });
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].email, 'chanda@example.com');
  assert.deepEqual(t.calls[0].settings, { url: `${APP_ORIGIN}${PASSWORD_RESET_ROUTE}` });
});

await check('a refused continuation URL is retried once without it, and the email still goes out', async () => {
  for (const failure of [
    err('auth/unauthorized-continue-uri'),
    err('auth/invalid-continue-uri'),
    err('auth/missing-continue-uri'),
    err('auth/argument-error'),
    new Error('The continue URL provided is invalid'),
    err('', 'UNAUTHORIZED_DOMAIN : continue uri not allowed'),
    err('', 'The continue URL provided is invalid'),
  ]) {
    const t = transport({ send: failure });
    const result = await requestPasswordResetEmail({ email: 'a@b.co', send: t.send, fallbackSend: t.fallbackSend });
    assert.equal(result.sent, true);
    assert.equal(result.retried, true);
    assert.equal(result.via, 'default-return-page');
    assert.equal(t.calls.length, 2, 'exactly one retry');
    assert.ok(t.calls[0].settings, 'first attempt carries the canonical return URL');
    assert.equal(t.calls[1].settings, null, 'the retry carries no optional settings');
    assert.equal(t.calls[1].email, 'a@b.co');
  }
});

await check('when no fallback sender is given, the same sender is called again without settings', async () => {
  const calls = [];
  const result = await requestPasswordResetEmail({
    email: 'a@b.co',
    send: async (email, settings) => {
      calls.push({ email, settings: settings === undefined ? null : settings });
      if (calls.length === 1) throw err('auth/unauthorized-continue-uri');
    },
  });
  assert.equal(result.retried, true);
  assert.equal(result.via, 'default-return-page');
  assert.deepEqual(calls.map((call) => call.settings !== null), [true, false]);
  assert.equal(calls[0].email, calls[1].email);
});

await check('the low-level transport keeps the same contract', async () => {
  const ok = transport();
  assert.deepEqual(await deliverPasswordResetEmail({ email: 'a@b.co', send: ok.send, fallbackSend: ok.fallbackSend }), {
    sent: true,
    email: 'a@b.co',
    retried: false,
    via: 'continue-url',
    // The link's one-time code, when the sender says which link it sent (this
    // app's own mail route does); '' when it does not, as the Firebase SDK
    // does not. Nothing is ever made up in its place.
    oobCode: '',
  });
  // A sender that does say which link it sent has that code handed on, on the
  // first attempt …
  const named = answerLater();
  assert.equal((await deliverPasswordResetEmail({ email: 'a@b.co', send: named })).oobCode, 'the-link-code');
  // … and on the one retry (the first answer was about the return URL; the
  // second, sent without it, names the link).
  const refusal = err('auth/invalid-continue-uri');
  const afterRetry = await deliverPasswordResetEmail({ email: 'a@b.co', send: refusing(refusal), fallbackSend: answerLater() });
  assert.deepEqual(afterRetry, { sent: true, email: 'a@b.co', retried: true, via: 'default-return-page', oobCode: 'the-link-code' });
  const refused = transport({ send: err('auth/invalid-continue-uri') });
  assert.equal((await deliverPasswordResetEmail({ email: 'a@b.co', send: refused.send, fallbackSend: refused.fallbackSend })).retried, true);
  await assert.rejects(() => deliverPasswordResetEmail({ email: 'a@b.co' }), /requires a send function/);
});

await check('a failure that is not an Error is described in plain words, never by its own text', async () => {
  // (Seen for real: a failure reached the reset screen as the function that
  // was to answer, and its message was the text of that function.)
  assert.match(passwordResetSource, /typeof failure === 'function'/, 'every described reset failure is first made an Error, in passwordReset.js');
  assert.match(authErrorSource, /notAnError/, 'and the developer\'s hint for it is words, in authErrors.js');
  for (const oddFailure of [undefined, null, 42, () => {}, 'a string', { code: 'auth/x' }]) {
    const info = resetFailureInfo(oddFailure, context);
    assert.ok(info && typeof info.message === 'string' && info.message.trim().length > 0, `a described failure for ${typeof oddFailure}`);
    assert.doesNotMatch(info.message, /=>|function\s*\(/, 'never the text of a function');
    assert.doesNotMatch(info.hint, /undefined error|=>/, 'and the developer\'s hint is words too');
  }
  // The transport throws a failure of the one retry on as an Error, with a
  // reason in it, when it is not one already.
  const refusal = err('auth/invalid-continue-uri');
  for (const failure of ['the mail route said no', { code: 'auth/quota-exceeded' }]) {
    let thrown = null;
    try {
      await deliverPasswordResetEmail({
        email: 'a@b.co',
        send: refusalMadeInTheCaller,
        fallbackSend: async () => {
          throw failure;
        },
      });
    } catch (caught) {
      thrown = caught;
    }
    assert.ok(thrown instanceof Error, `the failure is an Error, not ${typeof thrown}`);
    assert.doesNotMatch(String(thrown.message), /function|=>/, 'the reason is words, not the text of a function');
  }
  // The same on the first attempt: a sender that answers with itself has not
  // sent anything, and is not reported as sent.
  const self = async function answersWithItself() {
    return self;
  };
  let firstFailure = null;
  try {
    await deliverPasswordResetEmail({ email: 'a@b.co', send: self });
  } catch (thrown) {
    firstFailure = thrown;
  }
  assert.ok(firstFailure instanceof Error, `the failure is an Error, not ${typeof firstFailure}`);
  assert.doesNotMatch(firstFailure.message, /function|=>/, 'the reason is words, not the text of a function');
  // A sender that answers with nothing at all, as the Firebase SDK does, has
  // sent the mail: that is a success.
  const nothing = async function likeTheFirebaseSdk() {};
  assert.deepEqual(await deliverPasswordResetEmail({ email: 'a@b.co', send: refusalMadeInTheCaller, fallbackSend: nothing }), {
    sent: true,
    email: 'a@b.co',
    retried: true,
    via: 'default-return-page',
    oobCode: '',
  });
});


await check('no other failure is ever retried', async () => {
  for (const code of [
    'auth/too-many-requests',
    'auth/quota-exceeded',
    'auth/network-request-failed',
    'auth/operation-not-allowed',
    'auth/user-disabled',
    'auth/invalid-email',
    'auth/internal-error',
    'auth/unauthorized-domain',
    'auth/something-brand-new',
  ]) {
    assert.equal(shouldRetryWithoutContinueUrl(err(code)), false, `${code} must not trigger a retry`);
    const t = transport({ send: err(code) });
    await assert.rejects(() => requestPasswordResetEmail({ email: 'a@b.co', send: t.send, fallbackSend: t.fallbackSend }));
    assert.equal(t.calls.length, 1, `${code} must cost one request only`);
  }
  assert.equal(shouldRetryWithoutContinueUrl(null), false);
  assert.equal(shouldRetryWithoutContinueUrl(undefined), false);
  assert.equal(shouldRetryWithoutContinueUrl('auth/unauthorized-continue-uri'), true);
  // A known Firebase code is taken at its word, whatever its text says.
  assert.equal(shouldRetryWithoutContinueUrl(Object.assign(new Error('continue url rate limited'), { code: 'auth/too-many-requests' })), false);
  // A sender that throws synchronously is handled like a rejected promise.
  let calls = 0;
  const result = await requestPasswordResetEmail({
    email: 'a@b.co',
    send: () => {
      calls += 1;
      if (calls === 1) throw err('auth/unauthorized-continue-uri');
    },
  });
  assert.equal(result.retried, true);
  assert.equal(calls, 2);
  for (const code of CONTINUE_URL_ERROR_CODES) assert.equal(shouldRetryWithoutContinueUrl(err(code)), true);
});

await check('when the retry fails too, the second error is reported — never a false success', async () => {
  const t = transport({ send: err('auth/unauthorized-continue-uri'), fallbackSend: err('auth/network-request-failed') });
  await assert.rejects(
    () => requestPasswordResetEmail({ email: 'a@b.co', send: t.send, fallbackSend: t.fallbackSend }),
    (error) => {
      assert.equal(error.code, 'auth/network-request-failed');
      assert.equal(error.passwordReset.kindOfFailure, 'network');
      return true;
    }
  );
  assert.equal(t.calls.length, 2);
});

await check('the "without the return URL" route works on its own, and is still validated', async () => {
  const t = transport();
  const result = await requestPasswordResetEmail({ email: 'a@b.co', send: t.send, fallbackSend: t.fallbackSend, skipContinueUrl: true });
  assert.equal(result.sent, true);
  assert.equal(result.via, 'server-request');
  assert.equal(t.calls.length, 1);
  assert.equal(t.calls[0].settings, null);
  const bad = transport();
  await assert.rejects(() => requestPasswordResetEmail({ email: 'nope', send: bad.send, skipContinueUrl: true }));
  assert.equal(bad.calls.length, 0);
});

await check('a synchronous throw from the sender is handled like a rejected promise', async () => {
  await assert.rejects(
    () =>
      requestPasswordResetEmail({
        email: 'a@b.co',
        send: () => {
          throw err('auth/too-many-requests');
        },
      }),
    (error) => error.passwordReset.kindOfFailure === 'rate-limit'
  );
});

console.log('\nEVERY FAILURE IS EXPLAINED IN PLAIN WORDS');

const NEVER_DEAD_END = (message) => {
  assert.ok(typeof message === 'string' && message.trim().length >= 15, `message too short: ${message}`);
  assert.notEqual(message, GENERIC_AUTH_MESSAGE);
  assert.doesNotMatch(message, /something went wrong/i);
  assert.doesNotMatch(message, /auth\//, 'a raw code must never reach the screen');
  assert.doesNotMatch(message, /undefined|null|\[object/i);
};

await check('no failure — known, unknown, or missing — produces a dead end', () => {
  const samples = [
    ...KNOWN_AUTH_ERROR_CODES.map((code) => err(code)),
    err('auth/a-code-invented-in-2027'),
    err('auth/requests-from-this-ip-address-are-blocked'),
    err('', 'The operation could not be completed'),
    new Error('Failed to fetch'),
    new TypeError("Cannot read properties of undefined (reading 'send')"),
    null,
    undefined,
    'a string',
    42,
    {},
    { code: 500 },
  ];
  for (const sample of samples) {
    const info = describePasswordResetError(sample, context);
    NEVER_DEAD_END(info.message);
    assert.equal(typeof info.detail, 'string');
    assert.equal(typeof info.hint, 'string');
    assert.ok(info.kindOfFailure, 'every failure has a kind');
  }
});

await check('the failure kinds drive the right advice and the right buttons', () => {
  const byCode = (code) => describePasswordResetError(err(code), context);

  const invalid = byCode('auth/invalid-email');
  assert.equal(invalid.kindOfFailure, 'invalid-address');
  assert.match(invalid.message, /valid email address/i);
  assert.equal(isRetryableResetFailure(invalid), false, 'pressing again cannot fix a typo');

  const limited = byCode('auth/too-many-requests');
  assert.equal(limited.kindOfFailure, 'rate-limit');
  assert.match(limited.message, /wait a minute/i);
  assert.ok(limited.retryInSeconds >= 30, 'a rate limit comes with a wait');
  assert.equal(isRetryableResetFailure(limited), true);

  const network = byCode('auth/network-request-failed');
  assert.equal(network.kindOfFailure, 'network');
  assert.match(network.message, /connection/i);
  assert.match(network.detail, /nothing was sent/i);
  assert.equal(isRetryableResetFailure(network), true);

  const config = byCode('auth/unauthorized-domain');
  assert.equal(config.kindOfFailure, 'configuration');
  assert.match(config.hint, /Authorized domains/);
  assert.match(config.hint, /phiko-trading/);
  assert.equal(isRetryableResetFailure(config), true);

  const disabled = byCode('auth/user-disabled');
  assert.equal(disabled.kindOfFailure, 'account');
  assert.match(disabled.message, /disabled/i);
  assert.match(disabled.message, /support/i);

  const expired = byCode('auth/expired-action-code');
  assert.equal(expired.kindOfFailure, 'action-code');
  assert.match(expired.message, /expired/i);
  assert.match(expired.detail, /new link/i);
  assert.equal(isRetryableResetFailure(expired), false, 'a dead link needs a new one, not the same one');
  assert.equal(isActionCodeError(err('auth/expired-action-code')), true);
  assert.equal(isActionCodeError(err('auth/invalid-action-code')), true);
  assert.equal(isActionCodeError(err('auth/missing-action-code')), true);
  assert.equal(isActionCodeError(err('auth/network-request-failed')), false);
});

await check('copy never reveals whether an address has an account', () => {
  for (const code of ['auth/user-not-found', 'auth/invalid-credential', 'auth/invalid-login-credentials']) {
    const info = describePasswordResetError(err(code), context);
    assert.equal(info.kindOfFailure, 'unconfirmed');
    assert.equal(info.unconfirmed, true);
    assert.doesNotMatch(info.message, /not found|no account|does not exist/i);
    assert.match(info.detail, /if an account exists/i);
  }
});

await check('every code this app knows has reset copy that differs from the dead end', () => {
  for (const [key, message] of Object.entries(RESET_ERROR_MESSAGES)) {
    NEVER_DEAD_END(message);
    assert.doesNotMatch(key, /\s/, 'keys are codes or buckets');
  }
  for (const code of [
    'auth/invalid-email',
    'auth/missing-email',
    'auth/too-many-requests',
    'auth/quota-exceeded',
    'auth/network-request-failed',
    'auth/user-disabled',
    'auth/expired-action-code',
    'auth/invalid-action-code',
    'auth/no-password-credential',
    'auth/operation-not-allowed',
    'auth/unauthorized-continue-uri',
  ]) {
    assert.ok(RESET_ERROR_MESSAGES[code] || describePasswordResetError(err(code), context).message, `${code} has copy`);
  }
});

await check('the console hint names the project and the exact setting to change', () => {
  const hint = describePasswordResetError(err('auth/unauthorized-continue-uri'), {
    projectId: 'phiko-trading',
    hostname: 'preview-123.vercel.app',
    origin: 'https://preview-123.vercel.app',
  }).hint;
  assert.match(hint, /Authorized domains/);
  assert.match(hint, /phiko-trading/);
  assert.match(hint, /preview-123\.vercel\.app/);
});

await check('a described error travels with the failure, so no screen has to re-derive it', async () => {
  const failure = err('auth/operation-not-allowed');
  const t = transport({ send: failure });
  await assert.rejects(
    () => requestPasswordResetEmail({ email: 'a@b.co', send: t.send, fallbackSend: t.fallbackSend, context }),
    (error) => {
      assert.equal(typeof error.passwordReset.message, 'string');
      assert.strictEqual(resetFailureInfo(error, context), error.passwordReset);
      return true;
    }
  );
  // …and an error that never passed through the request helper is still described.
  assert.equal(resetFailureInfo(err('auth/too-many-requests'), context).kindOfFailure, 'rate-limit');
  assert.equal(resetFailureInfo(null, context).kindOfFailure, 'unknown');
});

await check('the success message names the destination and says where else to look', () => {
  assert.equal(passwordResetSentMessage('a@b.co'), 'Password reset email sent to a@b.co. Please check your inbox.');
  assert.doesNotMatch(passwordResetSentMessage('a@b.co'), /Could not/);
  assert.match(PASSWORD_RESET_SPAM_HINT, /spam/i);
  assert.match(PASSWORD_RESET_SPAM_HINT, /once/i);
});

console.log('\nACCOUNTS WITHOUT A PASSWORD');

await check('an account that signs in with Google has no password to reset', () => {
  const google = { email: 'a@b.co', providerData: [{ providerId: 'google.com' }] };
  assert.deepEqual(providerIdsOf(google), ['google.com']);
  assert.equal(federatedProviderLabel(google), 'Google');
  assert.equal(federatedProviderLabel({ providerData: [{ providerId: 'apple.com' }] }), 'Apple');
  assert.equal(federatedProviderLabel({ providerData: [{ providerId: 'password' }, { providerId: 'google.com' }] }), '');
  assert.equal(federatedProviderLabel({ providerData: [{ providerId: 'email' }] }), '');
  assert.equal(federatedProviderLabel({ providerData: [{ providerId: 'saml.custom' }] }), 'the service you signed up with');
  assert.equal(federatedProviderLabel(null), '');
});

await check('the refusal is a real error with plain copy, not a silent success', () => {
  const error = noPasswordError('Google');
  assert.equal(error.code, 'auth/no-password-credential');
  assert.equal(error.providerLabel, 'Google');
  const info = describePasswordResetError(error, context);
  assert.equal(info.kindOfFailure, 'account');
  assert.match(info.message, /no Seedwel Hub password/i);
  assert.equal(isRetryableResetFailure(info), false);
  assert.ok(AUTH_ERROR_MESSAGES['auth/no-password-credential'], 'the code is also in the shared table');
});

console.log('\nTHE LINK IN THE EMAIL ALWAYS REACHES THE RIGHT SCREEN');

await check('a reset code on any path of the site is carried to the reset screen', () => {
  for (const path of ['/', '/login', '/login/', '/settings', '/forgot-password', '/anything/deep']) {
    assert.equal(resetPasswordRouteFor(path, '?mode=resetPassword&oobCode=abc123'), `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=abc123`, path);
  }
  // Extra parameters (Firebase adds language and tenant hints) are kept.
  assert.equal(resetPasswordRouteFor('/', '?mode=resetPassword&oobCode=abc&hl=en'), `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=abc&hl=en`);
  assert.equal(resetPasswordRouteFor('/', 'mode=resetPassword&oobCode=abc'), `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=abc`);
  assert.equal(hasPasswordResetCode('?mode=resetPassword&oobCode=abc'), true);
  assert.equal(hasPasswordResetCode('?mode=resetPassword'), false);
  assert.equal(hasPasswordResetCode(''), false);
});

await check('unrelated URLs are left exactly as they are', () => {
  for (const [path, search] of [
    [RESET_PASSWORD_PAGE, '?mode=resetPassword&oobCode=abc'],
    [`${RESET_PASSWORD_PAGE}/`, '?mode=resetPassword&oobCode=abc'],
    ['/login', '?passwordReset=complete'],
    ['/login', '?redirect=%2Fsettings'],
    ['/', ''],
    ['/', '?mode=resetPassword&oobCode='],
    ['/', '?mode=verifyEmail&oobCode=abc'],
    ['/settings', '?tab=password'],
  ]) {
    assert.equal(resetPasswordRouteFor(path, search), '', `${path}${search} must not be redirected`);
  }
});

await check('a verify-email action link goes to the branded code screen', () => {
  assert.equal(authActionRouteFor('?mode=verifyEmail&oobCode=abc'), '/verify-email?mode=verifyEmail&oobCode=abc', 'the code travels with the route, trimmed and nothing else');
  assert.equal(authActionRouteFor('?mode=VerifyEmail&oobCode=%20abc%20&lang=en'), '/verify-email?mode=verifyEmail&oobCode=abc');
  // Wherever the link was aimed — the log-in screen, the home page, the
  // Android app — it opens the screen that redeems its code, and the code goes
  // with it. A route without the code would open that screen with nothing to do.
  assert.equal(routeFromAppUrl(`${APP_ORIGIN}/login?mode=verifyEmail&oobCode=abc`), '/verify-email?mode=verifyEmail&oobCode=abc');
  assert.equal(routeFromAppUrl(`${APP_ORIGIN}/?mode=verifyEmail&oobCode=abc`), '/verify-email?mode=verifyEmail&oobCode=abc');
  assert.equal(routeFromAppUrl('seedwelhub://login?mode=verifyEmail&oobCode=%20abc%20'), '/verify-email?mode=verifyEmail&oobCode=abc');
  assert.equal(routeFromAppUrl(`${APP_ORIGIN}/verify-email?mode=verifyEmail&oobCode=abc`), '/verify-email?mode=verifyEmail&oobCode=abc');
  assert.equal(routeFromAppUrl(`${APP_ORIGIN}/reset-password?mode=resetPassword&oobCode=%20abc%20&lang=en`), `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=abc`);
  assert.equal(authActionRouteFor('?mode=resetPassword&oobCode=abc'), `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=abc`);
  assert.equal(authActionRouteFor('?mode=verifyEmail'), '');
  assert.equal(authActionRouteFor(''), '');
  assert.equal(authActionRouteFor(null), '');
});

await check('a finished reset is announced on the login screen, and never by an address', () => {
  // The address itself: the log-in screen, with nothing in it.
  assert.equal(new URL(PASSWORD_RESET_ROUTE, APP_ORIGIN).pathname, '/login');
  assert.equal(new URL(PASSWORD_RESET_ROUTE, APP_ORIGIN).search, '');
  assert.equal(new URL(PASSWORD_RESET_ROUTE, APP_ORIGIN).origin, APP_ORIGIN);
  // An announcement that nobody made is not there to be read, and looking
  // for it does not invent one.
  forgetFinishedReset();
  assert.equal(hasFinishedReset(), false);
  assert.equal(takeFinishedResetMessage(), '');
  // The reset screen announces a finished reset in the page the password was
  // saved in. The router may look at the announcement — without using it up —
  // and the log-in screen reads it once.
  const sentence = announcePasswordResetDone();
  assert.equal(hasFinishedReset(), true);
  assert.equal(hasFinishedReset(), true, 'looking does not use the announcement up');
  assert.equal(takeFinishedResetMessage(), sentence);
  assert.equal(hasFinishedReset(), false, 'reading does');
  assert.equal(takeFinishedResetMessage(), '', 'and it is shown once');
  // An announcement is not kept for ever, and not for a page that has just
  // been loaded: a link that opens /login is not the page the password was
  // saved in.
  const now = 1_000_000;
  announcePasswordResetDone({}, now);
  assert.equal(hasFinishedReset({ now: now + 1 }), true);
  assert.equal(hasFinishedReset({ now: now + RESET_DONE_NOTICE_MS + 1 }), false);
  assert.equal(takeFinishedResetMessage({ now, newPage: true }), '');
  announcePasswordResetDone({}, now);
  assert.equal(takeFinishedResetMessage({ now: now + RESET_DONE_NOTICE_MS + 1 }), '');
  assert.equal(takeFinishedResetMessage({ now: now - 1 }), '');
  forgetFinishedReset();
  // A device that stays signed in to a different account is told that, and
  // not that it has been signed out.
  assert.equal(announcePasswordResetDone({ keptOtherSession: true }), RESET_KEPT_OTHER_SESSION_MESSAGE);
  assert.equal(takeFinishedResetMessage(), RESET_KEPT_OTHER_SESSION_MESSAGE);
  forgetFinishedReset();
  // The old address of the confirmation is still recognised, so that it can be
  // cleaned off an address bar — and that is all it is good for.
  assert.equal(isPasswordResetCompletion('?passwordReset=complete'), true);
  assert.equal(isPasswordResetCompletion('passwordReset=complete&redirect=%2F'), true);
  assert.equal(isPasswordResetCompletion('?passwordReset=failed'), false);
  assert.equal(isPasswordResetCompletion(''), false);
  assert.equal(withoutResetCompletion('?passwordReset=complete'), '');
  assert.equal(withoutResetCompletion('?passwordReset=complete&redirect=%2F'), '?redirect=%2F');
  assert.equal(hasFinishedReset(), false, 'recognising the old address announces nothing');
  assert.equal(takeFinishedResetMessage(), '', 'recognising the old address shows nothing');
});

await check('the continue-URL for the reset mail is the in-app screen, and canonical', () => {
  const settings = getAuthActionSettings('resetPassword');
  assert.deepEqual(settings, { url: `${APP_ORIGIN}${RESET_PASSWORD_PAGE}` });
  assert.equal(new URL(getAuthActionSettings('resetPassword', 'http://evil.example').url).origin, APP_ORIGIN);
  assert.equal(new URL(getAuthActionSettings('verifyEmail').url).pathname, '/verify-email');
  assert.throws(() => getAuthActionSettings('somethingElse'), /Unsupported account email action/);
});

await check('the Android app turns a reset link into the same in-app route', () => {
  assert.equal(routeFromAppUrl(`${APP_ORIGIN}/?mode=resetPassword&oobCode=abc`), `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=abc`);
  assert.equal(routeFromAppUrl(`${APP_ORIGIN}/login?mode=resetPassword&oobCode=abc`), `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=abc`);
  assert.equal(routeFromAppUrl('seedwelhub://login?mode=resetPassword&oobCode=abc'), `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=abc`);
  assert.equal(routeFromAppUrl(`${APP_ORIGIN}/settings?tab=password`), '/settings?tab=password');
  assert.equal(routeFromAppUrl('https://evil.example/?mode=resetPassword&oobCode=abc'), null, 'foreign hosts are never opened');
  assert.equal(routeFromAppUrl('not a url'), null);
});

console.log('\nTHE SCREENS SHOW WHAT HAPPENED');

const settingsPage = await read('src/pages/SettingsPage.jsx');
const resetSection = await read('src/components/auth/PasswordResetSection.jsx');
const notice = await read('src/components/auth/PasswordResetNotice.jsx');
const forgotPage = await read('src/pages/ForgotPasswordPage.jsx');
const registerPage = await read('src/pages/RegisterPage.jsx');
const resetPage = await read('src/pages/ResetPasswordPage.jsx');
const loginPage = await read('src/pages/LoginPage.jsx');
const appSource = await read('src/App.jsx');
// The guard in front of the screens for signed-out visitors. It was written
// inside App.jsx until it was given a file of its own, so that it can be run
// and pressed by itself (see verify-password-reset-screens.mjs): the two are
// read together here, as the way into those screens.
const publicOnly = await read('src/components/auth/PublicOnly.jsx');
const wayIntoPublicScreens = `${appSource}\n${publicOnly}`;
const mainSource = await read('src/main.jsx');
const hook = await read('src/hooks/usePasswordReset.js');
const authSource = await read('src/firebase/auth.js');
const css = await read('src/index.css');
const native = (source) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

await check('the dead-end sentence is gone from the whole app', () => {
  for (const [name, source] of Object.entries({ settingsPage, resetSection, forgotPage, registerPage, resetPage, loginPage, hook })) {
    assert.doesNotMatch(native(source), /Could not send reset email/, `${name} still shows the dead end`);
  }
  // The notice component may name the old sentence in its header comment, to
  // explain why it exists — but never in something a person can read.
  assert.doesNotMatch(native(notice), /Could not send reset email/);
  assert.doesNotMatch(notice, />[^<]*Could not send reset email/);
});

await check('Settings → Password goes through the shared request and shows the full result', () => {
  assert.match(settingsPage, /<PasswordResetSection/);
  assert.doesNotMatch(native(settingsPage), /sendPasswordReset\(/, 'the page must not send by itself any more');
  assert.match(resetSection, /usePasswordReset/);
  assert.match(resetSection, /ResetErrorNotice/);
  assert.match(resetSection, /ResetSentNotice/);
  assert.match(resetSection, /hasPasswordCredential/);
  assert.match(resetSection, /linkedProviderLabel/);
  assert.match(resetSection, /\{address\}/, 'the destination is named');
  assert.match(resetSection, /loading=\{reset\.sending\}/, 'the button reports progress and blocks a double tap');
  assert.match(notice, /role="alert"/);
});

await check('every failure is rendered in place, in plain words, with a way forward', () => {
  assert.match(notice, /role="alert"/);
  assert.match(notice, /role="status"/);
  assert.match(notice, /info\.message/);
  assert.match(notice, /info\.detail/);
  assert.match(notice, /onRetry/);
  assert.match(notice, /authDebug/);
  assert.match(notice, /PASSWORD_RESET_SPAM_HINT/);
  // The success copy is identical on every screen because it has one source.
  for (const source of [resetSection, forgotPage, registerPage]) {
    assert.match(source, /ResetSentNotice/);
    assert.match(source, /ResetErrorNotice/);
  }
});

await check('a double tap cannot send two emails, a successful send starts a cooldown, and a retry after a failure is never blocked', () => {
  assert.match(hook, /inFlight/);
  assert.match(hook, /RESET_COOLDOWN_SECONDS/);
  // The wait after a send blocks a second send — but never an explicit retry of
  // a failed one, and never the retry Firebase itself asked to wait for.
  assert.match(hook, /if \(cooldownRef\.current > 0 && !isRetry\) return \{ sent: false, coolingDown: true \}/);
  assert.match(hook, /const isRetry = address === lastAttempt\.current && stateRef\.current === 'error'/);
  assert.doesNotMatch(hook, /setCooldown\(info\.retryInSeconds\)/, 'a rate-limit answer must not lock the retry button on this device');
  assert.match(hook, /startCooldown\(RESET_COOLDOWN_SECONDS\)/, 'a successful send starts the wait');
  assert.ok(RESET_COOLDOWN_SECONDS >= 30 && RESET_COOLDOWN_SECONDS <= 120);
});

await check('the forgot-password screen uses the same request and the same notices', () => {
  assert.match(forgotPage, /usePasswordReset/);
  assert.match(forgotPage, /ResetErrorNotice/);
  assert.match(forgotPage, /ResetSentNotice/);
  assert.doesNotMatch(native(forgotPage), /friendlyAuthError/);
  assert.match(forgotPage, /federatedProviderForEmail/, 'a Google-only account is told so');
  assert.match(forgotPage, /type="email"/);
  assert.match(forgotPage, /noValidate/, 'validation messages are ours, not the browser’s');
});

await check('a failed verification email after registration no longer strands the new account', () => {
  assert.match(registerPage, /usePasswordReset/);
  assert.match(registerPage, /ResetSentNotice/);
  assert.match(registerPage, /deliveryFailed/);
  assert.match(registerPage, /Continue to Seedwel Hub/, 'the new account can always get in');
  assert.match(registerPage, /Send a password reset email instead/);
  assert.match(registerPage, /accountCreated/);
  assert.doesNotMatch(native(registerPage), /emailSend/, 'the dead-end loop through /verify-email?emailSend=failed is gone');
});

await check('a reset link opens an in-app form that redeems the code and states the outcome', () => {
  assert.match(appSource, /path="\/reset-password"/);
  // The link is checked with Firebase, through the one call that also hands
  // on a described refusal — for a link sent in place of a six-digit code as
  // for every other — and never through a bare check of its own.
  assert.match(resetPage, /verifyResetCodeOfAnyMail/);
  assert.doesNotMatch(resetPage, /verifyPasswordResetCode/);
  assert.match(authSource, /return await verifyPasswordResetCode\(oobCode\)/, 'and that call is the Firebase check itself underneath');
  assert.match(resetPage, /completePasswordReset/);
  assert.match(resetPage, /waitForAuthReady/);
  assert.match(resetPage, /ResetErrorNotice/);
  assert.match(resetPage, /PASSWORD_RESET_ROUTE/);
  assert.match(resetPage, /resetAddress|reset-address/);
  assert.match(resetPage, /autoComplete="new-password"/);
  assert.match(resetPage, /Passwords do not match/);
  assert.match(resetPage, /missing-action-code/, 'a link without its code is answered, not sent to Firebase');
  assert.match(authSource, /firebaseConfirmPasswordReset\(auth, String\(oobCode \?\? ''\)\.trim\(\)/);
});

await check('the reset screen is reachable whether or not the device is signed in', () => {
  const routeLine = appSource.split('\n').find((line) => line.includes('path="/reset-password"'));
  assert.ok(routeLine, 'route missing');
  assert.doesNotMatch(routeLine, /PublicOnly/, 'a signed-in device must be able to use a reset link');
  assert.match(appSource, /<PublicOnly>/, 'the screens for signed-out visitors are drawn behind their guard');
  assert.match(wayIntoPublicScreens, /hasFinishedReset\(\)/, 'the login banner stays reachable while signed in, once it has been announced in this page');
  assert.match(wayIntoPublicScreens, /isPasswordResetCompletion\(location\.search\)/, 'and for an address in the old shape, which the login screen cleans');
  assert.match(appSource, /resetPasswordRouteFor\(location\.pathname, location\.search\)/);
  assert.match(appSource, /<AuthActionLinkRedirect \/>/);
});

await check('every way into the app rewrites a reset link before the router reads it', () => {
  assert.match(mainSource, /normalisePasswordResetLink\(\)/);
  assert.match(mainSource, /resetPasswordRouteFor\(window\.location\.pathname, window\.location\.search\)/);
  assert.match(mainSource, /window\.history\.replaceState/);
  assert.match(mainSource, /if \(resetPasswordRouteFor\(window\.location\.pathname, window\.location\.search\)\) return false;/, 'a reset link on "/" is not treated as the home page');
});

await check('the login screen announces the finished reset and offers a real password toggle', () => {
  assert.match(loginPage, /takeFinishedResetMessage\(/, 'the banner is shown for an announcement made in this page');
  assert.doesNotMatch(loginPage, /queryValue\(search, ['"]passwordReset['"]\)/, 'and never for a word in the address');
  assert.match(loginPage, /role="status"/);
  assert.match(loginPage, /Your password has been reset/);
  assert.match(loginPage, /password-field__toggle/);
  assert.match(loginPage, /type=\{showPassword \? 'text' : 'password'\}/);
});

await check('the auth layer logs the real code instead of swallowing it', () => {
  assert.match(authSource, /console\.error\(\s*`\[SeedwelHub auth\] password-reset \$\{info\.kindOfFailure\} failure \(\$\{info\.code \|\| 'no code'\}\)`/);
  assert.match(authSource, /withResetDescription\(error, authContext\(\)\)/);
  assert.match(authSource, /passwordResetErrorInfo/);
  // The request no longer looks at the host the page is served from.
  assert.doesNotMatch(native(authSource), /window\.location\.origin[^;]*sendPasswordReset/);
  const sendBody = authSource.slice(authSource.indexOf('export async function sendPasswordReset'), authSource.indexOf('export function passwordResetErrorInfo'));
  assert.doesNotMatch(native(sendBody), /window\./, 'sendPasswordReset must not read window');
  assert.doesNotMatch(native(sendBody), /currentEmailActionOrigin\(/);
});

await check('the new surfaces are styled, readable and usable with a thumb', () => {
  for (const selector of ['.reset-result', '.reset-result__actions', '.reset-address', '.password-field', '.password-field__toggle', '.reset-actions']) {
    assert.ok(css.includes(`${selector} {`) || css.includes(`${selector},`), `${selector} has no styles`);
  }
  const toggle = css.slice(css.indexOf('.password-field__toggle {'), css.indexOf('.checkbox-row {'));
  assert.match(toggle, /min-height: 36px/);
  assert.match(toggle, /position: absolute/);
});

await check('an unreadable profile no longer leaves Settings spinning forever', () => {
  assert.match(settingsPage, /ErrorState/);
  assert.match(settingsPage, /onRetry/);
  assert.match(settingsPage, /We could not load your settings/);
  assert.match(settingsPage, /LoadingState/);
  assert.doesNotMatch(native(settingsPage), /loading \|\| !profile\)/);
});

console.log(`\n${passed} password-reset checks passed.`);
