import assert from 'node:assert/strict';
import { APP_ORIGIN } from '../src/utils/constants.js';
import { getAuthActionSettings } from '../src/utils/authEmailLinks.js';

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

console.log('\nFIREBASE AUTH EMAIL ACTION LINKS');
check('verification continues to the branded in-app verification screen', () => {
  const settings = getAuthActionSettings('verifyEmail', APP_ORIGIN);
  const url = new URL(settings.url);
  assert.equal(url.origin, APP_ORIGIN);
  assert.equal(url.pathname, '/verify-email');
});
check('password reset continues to login with a success message state', () => {
  const settings = getAuthActionSettings('resetPassword', APP_ORIGIN);
  const url = new URL(settings.url);
  assert.equal(url.origin, APP_ORIGIN);
  assert.equal(url.pathname, '/login');
  assert.equal(url.searchParams.get('passwordReset'), 'complete');
});
check('local development retains its localhost origin', () => {
  const settings = getAuthActionSettings('verifyEmail', 'http://localhost:5173');
  assert.equal(new URL(settings.url).origin, 'http://localhost:5173');
});
check('invalid/non-HTTPS production origin falls back to the canonical app URL', () => {
  const settings = getAuthActionSettings('verifyEmail', 'http://untrusted.example');
  assert.equal(new URL(settings.url).origin, APP_ORIGIN);
});
check('unsupported action names are rejected instead of creating arbitrary redirects', () => {
  assert.throws(() => getAuthActionSettings('adminRedirect', APP_ORIGIN), /Unsupported account email action/);
});

console.log(`\n${passed} email-link checks passed.`);
