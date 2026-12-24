import assert from 'node:assert/strict';
import { APP_ORIGIN } from '../src/utils/constants.js';
import { getAuthActionSettings } from '../src/utils/authEmailLinks.js';
import { PASSWORD_RESET_ROUTE, RESET_PASSWORD_PAGE, resetPasswordRouteFor } from '../src/utils/passwordReset.js';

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
check('password reset continues to the in-app screen that redeems the code', () => {
  const settings = getAuthActionSettings('resetPassword', APP_ORIGIN);
  const url = new URL(settings.url);
  assert.equal(url.origin, APP_ORIGIN);
  assert.equal(url.pathname, RESET_PASSWORD_PAGE);
  assert.equal(url.search, '');
});
check('the in-app reset screen hands over to the login success banner', () => {
  // A reset code that turns up on any other path is carried to the screen…
  const landed = resetPasswordRouteFor('/login', '?mode=resetPassword&oobCode=abc123');
  assert.equal(landed, `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=abc123`);
  // …which is itself never redirected again, and neither is an unrelated URL.
  assert.equal(resetPasswordRouteFor(RESET_PASSWORD_PAGE, '?mode=resetPassword&oobCode=abc123'), '');
  assert.equal(resetPasswordRouteFor('/login', '?passwordReset=complete'), '');
  // Once the code has been used the visitor is sent to the log-in screen. The
  // address carries nothing: that screen says the password was reset only
  // when the reset screen has just said so in the same page, and never
  // because a link asked it to.
  const handover = new URL(PASSWORD_RESET_ROUTE, APP_ORIGIN);
  assert.equal(handover.pathname, '/login');
  assert.equal(handover.search, '');
  assert.ok(handover.origin === APP_ORIGIN);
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
