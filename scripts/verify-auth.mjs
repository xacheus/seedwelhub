import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  AUTH_ERROR_MESSAGES,
  GENERIC_AUTH_MESSAGE,
  KNOWN_AUTH_ERROR_CODES,
  RESET_UNAVAILABLE_MESSAGE,
  UNKNOWN_AUTH_MESSAGE,
  describeAuthError,
  friendlyAuthError,
} from '../src/utils/authErrors.js';

const PROJECT = 'phiko-trading';
const HOST = 'seedwelhub.vercel.app';
const ORIGIN = `https://${HOST}`;
const context = { projectId: PROJECT, hostname: HOST, origin: ORIGIN };

let passed = 0;
function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

const err = (code, message = '') => Object.assign(new Error(message), { code });

console.log('\nFIREBASE AUTH ERROR COPY (no dead-end "Something went wrong")');

check('an unknown code is answered in plain words with a next step, never a dead end', () => {
  // This used to be "Something went wrong. Please try again." — the sentence
  // behind "Could not send reset email." being unreportable. A code this app
  // has never met now still gets honest, actionable copy.
  const unknown = describeAuthError(err('auth/some-brand-new-code'), context);
  assert.equal(unknown.message, UNKNOWN_AUTH_MESSAGE);
  assert.notEqual(unknown.message, GENERIC_AUTH_MESSAGE);
  assert.match(unknown.message, /try again/i);
  assert.match(unknown.message, /support/i);
  assert.equal(unknown.kind, 'unknown');
  assert.equal(unknown.code, 'auth/some-brand-new-code');
  // The raw code must still reach the developer through the hint/log.
  assert.match(unknown.hint, /auth\/some-brand-new-code/);
  // A failure with no code at all keeps the neutral fallback.
  assert.equal(describeAuthError(new Error('no code here'), context).message, GENERIC_AUTH_MESSAGE);
  assert.ok(RESET_UNAVAILABLE_MESSAGE.length > 20);
});

check('a missing error object still yields a safe message (never a crash)', () => {
  assert.equal(friendlyAuthError(null, context), GENERIC_AUTH_MESSAGE);
  assert.equal(describeAuthError(undefined).message, GENERIC_AUTH_MESSAGE);
  for (const junk of [null, undefined, 'text', 42, {}, { code: 7 }]) {
    const described = describeAuthError(junk, context);
    assert.ok(described.message && described.message.length > 10);
    assert.doesNotMatch(described.message, /undefined|auth\//);
  }
});

check('every mapped code has real copy that differs from the generic line', () => {
  for (const code of KNOWN_AUTH_ERROR_CODES) {
    const message = AUTH_ERROR_MESSAGES[code];
    assert.ok(message && message.trim().length > 10, `${code} has no message`);
    assert.notEqual(message, GENERIC_AUTH_MESSAGE, `${code} falls back to generic`);
    assert.doesNotMatch(message, /auth\//, `${code} leaks a raw code to users`);
  }
});

check('wrong password and invalid credential stay user-friendly', () => {
  for (const code of [
    'auth/wrong-password',
    'auth/invalid-credential',
    'auth/invalid-login-credentials',
  ]) {
    const info = describeAuthError(err(code), context);
    assert.equal(info.message, 'Incorrect email/password. Please try again.');
    assert.equal(info.kind, 'credentials');
  }
});

check('invalid email is called out specifically', () => {
  assert.equal(
    describeAuthError(err('auth/invalid-email'), context).message,
    'Please enter a valid email address.'
  );
});

check('an unauthorised deployment domain is named, not swallowed', () => {
  const info = describeAuthError(err('auth/unauthorized-domain'), context);
  assert.equal(info.kind, 'configuration');
  assert.match(info.message, /web address/i);
  assert.match(info.hint, /Authorized domains/);
  assert.match(info.hint, /seedwelhub\.vercel\.app/);
  assert.match(info.hint, /phiko-trading/);
});

check('a disabled Email/Password provider is reported as configuration', () => {
  for (const code of ['auth/operation-not-allowed', 'auth/configuration-not-found']) {
    const info = describeAuthError(err(code), context);
    assert.equal(info.kind, 'configuration', `${code} should be configuration`);
    assert.match(info.hint, /Email\/Password/);
    assert.match(info.hint, /phiko-trading/);
  }
});

check('an invalid or restricted API key is reported as configuration', () => {
  for (const code of [
    'auth/invalid-api-key',
    'auth/api-key-not-valid',
    'auth/api-key-not-valid.-please-pass-a-valid-api-key.',
    'auth/app-not-authorized',
  ]) {
    const info = describeAuthError(err(code), context);
    assert.equal(info.kind, 'configuration', `${code} should be configuration`);
    assert.notEqual(info.message, GENERIC_AUTH_MESSAGE);
  }
});

check('backend codes the SDK only kebab-cases are still classified', () => {
  const referrer = describeAuthError(err('auth/api-key-http-referrer-blocked'), context);
  assert.equal(referrer.kind, 'configuration');
  assert.match(referrer.hint, /API-key restrictions/);

  const project = describeAuthError(err('auth/project-not-found'), context);
  assert.equal(project.kind, 'configuration');
  assert.notEqual(project.message, GENERIC_AUTH_MESSAGE);

  const blocked = describeAuthError(err('auth/requests-from-this-ip-address-are-blocked'), context);
  assert.equal(blocked.kind, 'configuration');
  assert.notEqual(blocked.message, GENERIC_AUTH_MESSAGE);
});

check('blocked browser storage explains what the user can do', () => {
  for (const code of [
    'auth/web-storage-unsupported',
    'auth/operation-not-supported-in-this-environment',
  ]) {
    const info = describeAuthError(err(code), context);
    assert.equal(info.kind, 'environment');
    assert.match(info.message, /browser|storage/i);
  }
});

check('network failures are recognised even without a known code', () => {
  const info = describeAuthError(new Error('Failed to fetch'), context);
  assert.equal(info.kind, 'network');
  assert.match(info.message, /Network problem/);
});

check('email action-link failures point back at authorised domains', () => {
  const info = describeAuthError(err('auth/unauthorized-continue-uri'), context);
  assert.equal(info.kind, 'configuration');
  assert.match(info.hint, /Authorized domains/);
  assert.equal(
    describeAuthError(err('auth/expired-action-code'), context).message,
    'This link has expired. Please request a new one.'
  );
});

check('unknown failures still log the project for diagnosis', () => {
  const info = describeAuthError(err('auth/mystery'), { projectId: PROJECT });
  assert.match(info.hint, /phiko-trading/);
});

check('the friendly wrapper returns exactly the described message', () => {
  const error = err('auth/too-many-requests');
  assert.equal(
    friendlyAuthError(error, context),
    describeAuthError(error, context).message
  );
});

console.log('\nSIGN-IN SCREEN WIRING');
const loginSource = await readFile(
  new URL('../src/pages/LoginPage.jsx', import.meta.url),
  'utf8'
);

check('the login screen uses the classified error info, not a bare string', () => {
  assert.match(loginSource, /authErrorInfo/);
  assert.match(loginSource, /role="alert"/);
});

check('the raw code is only rendered behind the debug switch', () => {
  assert.match(loginSource, /authDebug/);
  assert.match(loginSource, /import\.meta\.env\.DEV/);
  assert.match(loginSource, /showAuthDebug && error\.code/);
});

console.log(`\n${passed} auth error checks passed.`);
