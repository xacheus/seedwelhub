// The checks behind verify-password-reset-ui.mjs: real screens, real presses.
//
// Each check mounts a real component from `src/` into a jsdom document (see
// `ui-harness.mjs` for how), stands in for the answers Firebase Auth would give,
// and then does what a person does — taps the button, types an address, opens a
// link from an email — and reads what is on the screen.
//
// A check fails when the screen would leave someone where the live site left
// them: "Could not send reset email." and nothing else.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { passwordUser } from './ui-harness.mjs';
import {
  announcePasswordResetDone,
  describePasswordResetError,
  forgetFinishedReset,
  isPasswordResetCompletion,
  PASSWORD_RESET_SPAM_HINT,
  PASSWORD_RESET_DONE_MESSAGE,
  PASSWORD_RESET_ROUTE,
  RESET_COOLDOWN_SECONDS,
  RESET_DONE_NOTICE_MS,
  RESET_PASSWORD_PAGE,
  RESET_REFUSAL_PARAM,
  RESET_KEPT_OTHER_SESSION_MESSAGE,
  resetPasswordRouteFor,
  authActionRouteFor,
  describeRefusedResetCode,
} from '../src/utils/passwordReset.js';
import { NETWORK_GENERIC_MESSAGE, RESET_UNAVAILABLE_MESSAGE } from '../src/utils/authErrors.js';

export default async function passwordResetUiChecks({ ui, check, log }) {
  const { stub } = ui;
  // A wrong name in ONLY_GROUP runs nothing and says so, instead of passing
  // every remaining check in silence.
  let groupsRun = 0;
  const group = async (title, fn) => {
    if (process.env.ONLY_GROUP && !title.includes(process.env.ONLY_GROUP)) return;
    groupsRun += 1;
    if (process.env.STOP_AT && title.includes(process.env.STOP_AT)) throw new Error('stopped');
    log(`\n${title}`);
    await fn();
  };
  if (process.env.ONLY_CHECK) {
    const original = check;
    check = (name, fn) => (name.includes(process.env.ONLY_CHECK) ? original(name, fn) : Promise.resolve());
  }
  if (process.env.UNTIL_CHECK) {
    const original = check;
    let reached = false;
    check = (name, fn) => {
      if (reached) return Promise.resolve();
      if (name.includes(process.env.UNTIL_CHECK)) reached = true;
      return original(name, fn);
    };
  }
  // A module of the project, loaded the way the app itself loads it: through
  // the project's Vite server, which applies its own replacements. A module
  // of the harness (the stand-ins) cannot be loaded that way — it needs Node —
  // so it is imported directly, but only once the harness has replaced Node's
  // globals with the test document's. A browser has one implementation of
  // `URLSearchParams`, `URL` and so on; a test document brings a second one,
  // and code that reads an address must be written so that the answer does not
  // depend on which of the two it meets.
  const page = (id) => ui.load(id);
  const harnessModule = async (name) => {
    const file = path.resolve(process.cwd(), 'scripts', `${name}.mjs`);
    if (!existsSync(file)) throw new Error(`scripts/${name}.mjs not found from ${process.cwd()}`);
    return import(pathToFileURL(file).href);
  };
  const stand = await harnessModule('ui-harness');
  // The stand-ins are the harness's own, but this file's helpers are this
  // file's own: `stub`, `auth`, `ui` and `check` are taken from `ui` and from
  // the arguments of the suite function (see the top of the function). They
  // must never be imported, or a suite would be setting answers on one
  // harness while the screen reads them from another.
  const { describedError, googleUser, profileOf, rejectsWith, resolvesWith, sentResult } = stand;
  // The same objects, checked once here so that a suite can never run half
  // against one harness and half against another.
  if (ui.stub !== stand.stub || ui.auth !== stand.auth) throw new Error('the harness helpers are not the harness being used');

  const { default: SettingsPage } = await page('/src/pages/SettingsPage.jsx');
  const { default: PasswordResetSection } = await page('/src/components/auth/PasswordResetSection.jsx');
  const { default: ForgotPasswordPage } = await page('/src/pages/ForgotPasswordPage.jsx');
  const { default: ResetPasswordPage } = await page('/src/pages/ResetPasswordPage.jsx');
  const { default: LoginPage } = await page('/src/pages/LoginPage.jsx');
  // The app's own guard in front of this screen (`PublicOnly` in
  // src/components/auth/PublicOnly.jsx) and the layout it is drawn in. The
  // app's whole list of screens (src/App.jsx) is deliberately not loaded
  // here: it would draw the home screen for a signed-in visitor, which needs
  // more of the app than these checks mount. The real router's own files are
  // used in its place — `ui.router` — and the home screen is named so that
  // it is recorded when the app asks for it, and never drawn.
  const { PublicOnly, AuthLayout } = await page('/src/components/auth/PublicOnly.jsx');
  const { Routes, Route } = ui.router;
  const HOME_SCREEN = ui.recordedScreen('pages/HomePage.jsx');
  // The log-in screen as the app routes to it for a device that is signed
  // in: inside the auth layout, behind the app's own guard. Opened this way,
  // the guard decides before the form is ever drawn — as on the site. (Signed
  // out, the guard lets everyone through to the screen, and is left out: the
  // screen alone, in its layout, with nothing of its own changed.)
  const signedInAsTheAppRoutesIt = () =>
    h(Routes, null, h(Route, { element: h(AuthLayout, null) }, h(Route, { path: '*', element: h(PublicOnly, null, h(LoginPage)) }), h(Route, { path: '/', element: HOME_SCREEN })));
  const { default: RegisterPage } = await page('/src/pages/RegisterPage.jsx');

  // The rules themselves, from the module the app is built with. Loaded the way
  // the app loads it, through the project's own Vite server, so that what is
  // checked is what is on disk — and the same module object the screens read,
  // so that an announcement made by a check is the one a screen finds.
  const rulesNow = await page('/src/utils/passwordReset.js');

  const { h } = ui;
  const ADDRESS = 'chanda@example.com';
  const NEW_PASSWORD = 'new-secret-1';
  const describe = (code, extra) => describedError(describePasswordResetError, code, extra);
  const sends = () => stub.callsTo('sendPasswordReset');
  const DEAD_END = /could not send reset email\.?/i;
  const NO_LEAK = /auth\/|Firebase|phiko-trading|\bError code\b/;
  // The words on the button that asks for a reset email. Settings → Password
  // says one thing and the forgot-password form another, and both must be
  // there, spelled exactly so. `sendButton()` finds whichever this screen
  // shows, so the checks below read the same on either.
  const SETTINGS_BUTTON = 'Send Password Reset Email';
  const FORGOT_BUTTON = 'Send Reset Email';
  const sendButton = () => ui.findButton(SETTINGS_BUTTON) || ui.findButton(FORGOT_BUTTON);
  const sendButtonName = () => (ui.findButton(SETTINGS_BUTTON) ? SETTINGS_BUTTON : FORGOT_BUTTON);
  // The forgot-password screen asks for a six-digit code first (see
  // requestPasswordResetOtp in src/firebase/auth.js). These are its answers,
  // as the real call gives them.
  const CODE_BUTTON = 'Send six-digit code';
  const LINK_INSTEAD = 'Email me a reset link instead';
  const CODE_MAIL_UNAVAILABLE = 'The email service could not send the code. Please try again in a few minutes.';
  const codeSentResult = (masked = 'c••••@example.com') => ({
    status: 'sent',
    via: 'brevo',
    maskedEmail: masked,
    expiresInSeconds: 600,
    cooldownSeconds: 60,
  });
  const codeRefused = (code, message, extra = {}) => async () => {
    throw Object.assign(new Error(message), { code }, extra);
  };
  const codeMailUnavailable = (notConfigured) =>
    codeRefused(
      notConfigured ? 'auth/otp-not-configured' : 'auth/delivery-failed',
      notConfigured
        ? 'Password reset email is not configured on the server. Please contact support.'
        : CODE_MAIL_UNAVAILABLE,
    );
  const codeSends = () => stub.callsTo('requestPasswordResetOtp');
  const codeConfirms = () => stub.callsTo('confirmPasswordReset');

  // Auth calls answer on a later turn, as they do over a real network. The
  // session stored on the device is the one a check signs in with, unless the
  // check gives `waitForAuthReady` an answer of its own.
  // (The stand-in already delivers every network answer on a later turn; this
  // keeps the request explicit in the checks that depend on it.)
  const authCall = (...names) => names.forEach((name) => stub.asyncNames.add(name));
  const quietDefaults = () => {
    authCall('sendPasswordReset', 'signIn', 'createUser', 'requestVerificationOtp', 'verifyPasswordResetCode', 'verifyResetCodeOfAnyMail', 'completePasswordReset', 'logout', 'requestPasswordResetOtp', 'confirmPasswordReset');
    // The mail service sends a code when it is asked to, unless a check says
    // otherwise. (The real call raises a bare error for an empty address; the
    // screen never makes it for one, and neither do the checks.)
    stub.when('requestPasswordResetOtp', async (address) => (String(address ?? '').trim() ? codeSentResult() : undefined));
    stub.when('confirmPasswordReset', async () => ({ ok: true, reset: true }));
    stub.when('federatedProviderForEmail', async () => '');
    stub.when('getCurrentUser', () => stub.signedInAs || null);
    stub.when('waitForAuthReady', async () => stub.signedInAs || null);
    stub.when('syncProfile', async () => null);
    stub.when('logout', async () => {});
  };

  // The signed-in Settings screen.
  async function openSettings({ user = passwordUser(), profile, url = '/settings?tab=password' } = {}) {
    stub.reset();
    quietDefaults();
    stub.signedInAs = user;
    ui.auth.currentUser = user;
    await ui.mount({ element: h(SettingsPage), url, user, profile: profile === undefined ? profileOf(user) : profile });
  }
  // The Password section alone, with any signed-in account.
  async function openSection(user, url = '/settings?tab=password') {
    stub.reset();
    quietDefaults();
    stub.signedInAs = user || null;
    ui.auth.currentUser = user || null;
    await ui.mount({ element: h(PasswordResetSection, { user, email: user?.email || '' }), url, user });
  }
  // What Firebase says about a link it will not accept. The real Firebase
  // module turns a raw refusal into a described one (src/firebase/auth.js) and
  // throws that, so the stand-in throws the described error too: a screen
  // sees the same thing in a check as it does on the site.
  const refuses = (code) => async () => {
    throw describe(code);
  };
  // What the check of a link that was refused looks like when it reaches a
  // screen. A refusal of the link (expired, used) is described by the rule
  // the Firebase module uses for it (see `verifyResetCodeOfAnyMail` in
  // src/firebase/auth.js): the words of that refusal. Any other failure is
  // described like every reset failure. Either way the description travels on
  // the error, so the screen never has to find words for a failure without one.
  const LINK_REFUSALS = ['auth/expired-action-code', 'auth/invalid-action-code'];
  const linkAnswer = (error, oobCode) => {
    if (LINK_REFUSALS.includes(error?.code)) return describeRefusedResetCode(oobCode, error);
    if (error?.passwordReset?.message) return error;
    return Object.assign(error && typeof error === 'object' ? error : new Error(String(error)), {
      passwordReset: describePasswordResetError(error),
    });
  };
  // The reset-password screen for a link from an email.
  // `codeMail` is the link from a mail that carries a six-digit code instead
  // (see `sendPasswordResetByCode` in src/firebase/auth.js): it names the
  // address the mail was sent to, or '' when it names none.
  // `notedRefusal` is the person having got here because the link that was
  // sent in place of a code had been refused by Firebase (see
  // `noteRefusedLinkForCodeMail`): the word of the refusal, 'expired' or 'used'.
  async function openResetLink({ code, user = null, verify, refused, refusedInAddress, codeMail, notedRefusal } = {}) {
    stub.reset();
    quietDefaults();
    forgetFinishedReset();
    if (notedRefusal) rulesNow.noteRefusedLinkForCodeMail(notedRefusal);
    stub.signedInAs = user || null;
    ui.auth.currentUser = user || null;
    // A refusal named in the address of the screen (`/reset-password?refused=used`,
    // see RESET_REFUSAL_PARAM): the link was refused before it got here, and
    // there is no code to ask Firebase about.
    const search =
      codeMail !== undefined
        ? `?mode=resetCode${codeMail ? `&email=${encodeURIComponent(codeMail)}` : ''}`
        : refusedInAddress !== undefined
          ? `?${RESET_REFUSAL_PARAM}=${refusedInAddress}`
          : code === undefined
            ? ''
            : `?mode=resetPassword&oobCode=${code}`;
    // The check of the link answers as the app's Firebase module does: see
    // `linkAnswer`.
    const asked = verify || (refused ? refuses(refused) : async () => ADDRESS);
    stub.when('verifyPasswordResetCode', async (oobCode) => {
      try {
        return await asked(oobCode);
      } catch (error) {
        throw linkAnswer(error, oobCode);
      }
    });
    // Firebase names the account a link was issued to when it vouches for the
    // link. The codes the checks open a link with were issued to the account
    // this device is signed in with, unless the check has already said whose
    // they are. (The stand-in's own default is not relied on here: `stub` in
    // this file is the harness's stub for this run, and the screen reads the
    // same one.)
    await ui.mount({ element: h(ResetPasswordPage, { user }), url: `${RESET_PASSWORD_PAGE}${search}`, user, profile: user ? profileOf(user) : null });
    // The link is checked with Firebase, and the device's own session read,
    // before the screen can say anything.
    await ui.until(
      () =>
        ui.has('Choose a new password') ||
        ui.has('Use the code in your email') ||
        (ui.has('This reset link cannot be used') && (ui.findButton('Email me a new reset link') || ui.findLink('Send me a new reset link'))),
      () => `the link was never checked. ${ui.shown()}`,
    );
  }
  // The forgot-password screen begins on its code request. `withLink` opens
  // its other half — the request for a link — the way a person gets there: by
  // pressing the button that offers it.
  async function openForgot(url = '/forgot-password', { withLink = false } = {}) {
    stub.reset();
    quietDefaults();
    stub.signedInAs = null;
    ui.auth.currentUser = null;
    await ui.mount({ element: h(ForgotPasswordPage), url, user: null });
    if (withLink) await ui.click(LINK_INSTEAD);
  }
  // Ask the screen for a code the way a person does, and wait for its answer:
  // the code was sent (the six boxes are there), or the screen says why not.
  async function sendCodeFor(address) {
    await ui.type('#fp-email', address);
    await ui.submit();
    await ui.until(() => !ui.findButton('Sending…') || ui.input('[aria-label="Digit 1 of 6"]', { optional: true }), () => 'the code request was never answered', { timeout: 1500 });
    await ui.settle(5);
  }
  // `announced` is for a check that has only just made the announcement
  // itself (the check of a page that has just been loaded does, and is not
  // signed in): without it, each look at the log-in screen begins with
  // nothing announced, as described inside.
  async function openLogin(url = '/login', user = null, { announced = false } = {}) {
    // Each look at the log-in screen begins with nothing announced: the
    // confirmation is made afresh by the reset screen in each check that
    // expects to see it (see `finishReset`).
    if (!announced) forgetFinishedReset();
    stub.reset();
    quietDefaults();
    stub.signedInAs = user;
    ui.auth.currentUser = user;
    ui.forgetScreensAskedFor();
    // The screen, inside the app's own layout — and, when the device is
    // signed in, behind the app's own guard for this screen as well (see
    // `signedInAsTheAppRoutesIt`). The form's fields are still #email and
    // #password, and the heading is still "Welcome back": the layout around
    // it adds nothing of either.
    const element = user
      ? h(signedInAsTheAppRoutesIt)
      : h(Routes, null, h(Route, { element: h(AuthLayout, null) }, h(Route, { path: '*', element: h(LoginPage) }), h(Route, { path: '/', element: HOME_SCREEN })));
    await ui.mount({ element, url, user, profile: user ? profileOf(user) : null });
  }
  // Open an address of the log-in screen the way a visitor gets there right
  // after saving a new password: from the reset screen itself, inside the
  // same page. Nothing is mounted anew — the device's session is the one
  // Firebase now reports, and the router is told the new address and draws
  // what belongs there (see `signedInAs` and `goTo` in the harness) — so the
  // announcement the reset screen has just made is still in memory, as it is
  // in a browser. (A page loaded anew has no such announcement: see the check
  // of that below.) The device is signed in as `user` from here on.
  async function goToLoginInTheSamePage(url = '/login', user = null) {
    stub.signedInAs = user;
    ui.forgetScreensAskedFor();
    await ui.signedInAs(user, user ? profileOf(user) : null);
    await ui.goTo(url);
  }
  async function openRegister() {
    stub.reset();
    quietDefaults();
    stub.signedInAs = null;
    stub.when('createUser', async (email) => ({ user: { uid: 'new1', email } }));
    await ui.mount({ element: h(RegisterPage), url: '/register', user: null });
    stub.when('requestVerificationOtp', async () => ({ ok: true }));
  }
  async function sendAddress(address) {
    await ui.type('#fp-email', address);
    await ui.submit();
    // The screen states the wait that follows a send (Firebase limits how often
    // it will mail one address); saying so is part of the answer, so a check
    // reads the screen once that line is there. The optional question about the
    // sign-in provider of the address is answered at once here, so it is
    // settled too; a check that holds that answer open inspects the screen
    // itself.
    await ui.until(() => ui.alert() || ui.has('Already sent.') || ui.has('This account signs in with'), () => 'the request was never answered', { timeout: 1500 });
    await ui.settle(5);
  }
  async function choosePasswords(password, confirm) {
    await ui.type('#rp-password', password);
    await ui.type('#rp-confirm', confirm);
    await ui.submit();
  }
  async function register(address = 'New.User@Example.com') {
    await ui.type('#reg-name', 'Chanda');
    await ui.type('#reg-email', address);
    await ui.type('#reg-country', 'Zambia');
    await ui.type('#reg-password', NEW_PASSWORD);
    await ui.type('#reg-confirm', NEW_PASSWORD);
    await ui.submit();
  }
  // No screen may ever show these.
  const neverTheDeadEnd = () => {
    assert.ok(!DEAD_END.test(ui.text()), `the dead-end sentence is on screen: ${ui.text()}`);
  };
  // The address written on the screen next to a control ("A new link will be
  // sent to <address>."), exactly as the screen shows it — or '' when there is
  // none. It is the address of the sentence that says where a new link goes —
  // the one that names it on this screen, and no other address the screen may
  // show. An email goes out only to an address that is there.
  const addressShownNextTo = () => {
    const note = ui.document.querySelector('.reset-note--for-link .reset-address');
    return note ? note.textContent.trim() : '';
  };

  /* ======================================================================== */
  await group('SETTINGS → PASSWORD, THE SCREEN THAT REPORTED "COULD NOT SEND RESET EMAIL."', async () => {
    await check('the tab opens, names the address and offers the one button', async () => {
      await openSettings();
      assert.ok(ui.has('Password'), ui.shown());
      assert.ok(ui.has(`We'll email a secure reset link to ${ADDRESS}.`) || ui.has(`We’ll email a secure reset link to ${ADDRESS}.`), ui.shown());
      assert.ok(ui.has('For your safety the link works once and expires after a short time.'), ui.shown());
      assert.deepEqual(ui.buttons().filter((label) => /Password Reset/.test(label)), [SETTINGS_BUTTON], 'one button, worded exactly like this');
      assert.ok(ui.findButton(SETTINGS_BUTTON), ui.shown());
      assert.equal(ui.findButton(SETTINGS_BUTTON).disabled, false);
      assert.equal(sends().length, 0, 'nothing is sent just by opening the tab');
      assert.equal(ui.alert(), '');
      neverTheDeadEnd();
    });

    await check('one tap sends exactly one email, for the address on the account, and says where to look', async () => {
      await openSettings();
      stub.when('sendPasswordReset', resolvesWith(sentResult(ADDRESS)));
      await ui.click(sendButtonName());
      assert.equal(sends().length, 1, 'one tap, one request');
      assert.equal(sends()[0].args[0], ADDRESS);
      assert.ok(ui.has(`Password reset email sent to ${ADDRESS}. Please check your inbox.`), ui.shown());
      assert.ok(ui.has(PASSWORD_RESET_SPAM_HINT), ui.shown());
      assert.match(ui.statusText(), /Password reset email sent to chanda@example\.com/, 'announced to assistive technology');
      assert.equal(ui.alert(), '', 'a success is not announced as an error');
      neverTheDeadEnd();
    });

    await check('while the request is in flight the button cannot be pressed a second time', async () => {
      await openSettings();
      const release = stub.hold('sendPasswordReset');
      await ui.tap(SETTINGS_BUTTON);
      const busyLabel = await ui.until(() => ui.findButton('Sending…') && 'Sending…', () => `no busy button. ${ui.shown()}`, { timeout: 500, step: 2 });
      assert.equal(ui.findButton(busyLabel).disabled, true);
      await ui.click(busyLabel, { force: true });
      assert.equal(sends().length, 1, 'a second tap during the request sends nothing');
      assert.ok(!ui.has('Password reset email sent to'), 'nothing is claimed before Firebase has answered');
      assert.equal(ui.alert(), '');
      await ui.act(async () => {
        release(sentResult(ADDRESS));
      });
      await ui.settle(30);
      assert.equal(sends().length, 1);
      assert.ok(ui.has('Password reset email sent to'), ui.shown());
    });

    await check('after a send the same button waits out the cooldown, and a tap in between sends nothing', async () => {
      await openSettings();
      stub.when('sendPasswordReset', resolvesWith(sentResult(ADDRESS)));
      await ui.click(sendButtonName());
      const waiting = ui.findButton('Resend available in');
      assert.ok(waiting, `expected the button to say how long to wait. ${ui.shown()}`);
      assert.equal(waiting.disabled, true);
      const seconds = Number(waiting.textContent.match(/(\d+)s/)[1]);
      assert.ok(seconds > 0 && seconds <= RESET_COOLDOWN_SECONDS, `cooldown ${seconds}s`);
      assert.ok(ui.findButton('Try again in') === null);
      await ui.click('Resend available in', { force: true });
      assert.equal(sends().length, 1);
      assert.equal(RESET_COOLDOWN_SECONDS, 60);
    });

    await check('a send is recorded as a security notification for the account owner', async () => {
      await openSettings();
      stub.when('sendPasswordReset', resolvesWith(sentResult(ADDRESS)));
      await ui.click(sendButtonName());
      assert.equal(stub.notifications.length, 1);
      assert.equal(stub.notifications[0].title, 'Password reset requested');
      assert.equal(stub.notifications[0].recipientId, 'u1');
      assert.equal(stub.notifications[0].type, 'security');
      assert.deepEqual(stub.notifications[0].related, { route: '/settings?tab=password' });
    });

    const failuresShown = [
      {
        what: 'the address was asked for too often',
        code: 'auth/too-many-requests',
        says: ['A reset email was requested very recently. Please wait a minute, then try again.', 'The limit protects your account'],
      },
      {
        what: 'the device is offline',
        code: 'auth/network-request-failed',
        says: [NETWORK_GENERIC_MESSAGE, 'Nothing was sent, so it is safe to try again once you are online.'],
      },
      {
        what: 'reset mails are switched off in the Firebase project',
        code: 'auth/operation-not-allowed',
        says: ['Password reset email is temporarily unavailable. Please try again later or contact support.'],
      },
      {
        what: 'Firebase answers with a code this app has never seen',
        code: 'auth/a-code-invented-after-this-was-written',
        says: [RESET_UNAVAILABLE_MESSAGE],
      },
      {
        what: 'the request never reached Firebase (no code at all)',
        code: '',
        says: [RESET_UNAVAILABLE_MESSAGE],
      },
      {
        what: 'the address on the account is not a valid email address',
        code: 'auth/invalid-email',
        says: ['Please enter a valid email address and try again.', 'Correct it in the Account tab, then come back here.'],
      },
      {
        what: 'the account has been disabled',
        code: 'auth/user-disabled',
        says: ['This account has been disabled, so a reset email cannot be sent. Please contact Seedwel support.'],
      },
      {
        what: 'today’s email quota is used up',
        code: 'auth/quota-exceeded',
        says: ['We have reached today’s email limit for password resets. Please try again later or contact Seedwel support.'],
      },
    ];

    for (const scenario of failuresShown) {
      await check(`when ${scenario.what}, the reason is on screen in plain words — never "Could not send reset email."`, async () => {
        await openSettings();
        stub.when('sendPasswordReset', rejectsWith(describe(scenario.code)));
        await ui.click(sendButtonName());
        const alert = ui.alert();
        for (const line of scenario.says) assert.ok(ui.has(line), `expected "${line}" on screen. ${ui.shown()}`);
        assert.ok(alert.includes(scenario.says[0]), `the failure must be announced as an alert. ${ui.shown()}`);
        neverTheDeadEnd();
        assert.ok(!NO_LEAK.test(ui.text()), `a raw code or console detail leaked on screen: ${ui.text()}`);
        assert.equal(ui.alerts().length, 1, 'exactly one alert');
        assert.ok(!ui.has('Password reset email sent to'), 'a failure is never dressed up as a success');
        assert.equal(stub.notifications.length, 0, 'no security notification for an email that was not sent');
        assert.equal(stub.toasts.length, 0, 'the reason stays on screen; it is not a toast that disappears');
        assert.ok(!ui.findButton('Sending…'), 'the button is not left spinning');
        // What may be offered to try again depends on the reason — the main
        // button always is — but something that works must always be there.
        const waysToRetry = ui.buttons().filter((label) => /^Try again$|^Send Password Reset Email( again)?$/.test(label));
        assert.ok(waysToRetry.length >= 1, `no way to try again. ${ui.shown()}`);
        if (ui.findButton('Try again')) assert.equal(ui.findButton('Try again').disabled, false, 'the retry must not be disabled');
        assert.ok(sendButton(), `the main button must stay available after a failure. ${ui.shown()}`);
        assert.equal(sendButton().disabled, false);
        assert.ok(!ui.findButton('Resend available in'), 'a failure does not start the success cooldown');
      });
    }

    await check('the rate-limit answer still lets "Try again" work straight away, and a retry is one more request', async () => {
      await openSettings();
      stub.when('sendPasswordReset', rejectsWith(describe('auth/too-many-requests')));
      await ui.click(sendButtonName());
      const retry = ui.findButton('Try again');
      assert.ok(retry, `no "Try again" offered. ${ui.shown()}`);
      assert.equal(ui.findButton('Try again').disabled, false, 'a rate-limit answer must not disable the retry on this device');
      assert.ok(sendButton(), `the main button invites another try. ${ui.shown()}`);
      stub.when('sendPasswordReset', resolvesWith(sentResult(ADDRESS)));
      await ui.click(retry);
      assert.equal(sends().length, 2, 'the retry costs exactly one more request');
      assert.ok(ui.has('Password reset email sent to chanda@example.com'), ui.shown());
      assert.equal(ui.alert(), '', 'the old failure is cleared once it succeeds');
    });

    await check('two failures in a row are both reported — a retry is never silent', async () => {
      await openSettings();
      stub.when('sendPasswordReset', rejectsWith(describe('auth/network-request-failed')));
      await ui.click(sendButtonName());
      assert.ok(ui.alert().includes(NETWORK_GENERIC_MESSAGE), ui.shown());
      stub.when('sendPasswordReset', rejectsWith(describe('auth/too-many-requests')));
      await ui.click('Try again');
      assert.equal(sends().length, 2, 'each tap is one request');
      assert.ok(ui.has('A reset email was requested very recently'), `second failure not shown. ${ui.shown()}`);
      // The very same failure again must also still be on screen afterwards.
      stub.when('sendPasswordReset', rejectsWith(describe('auth/network-request-failed')));
      await ui.click('Try again');
      assert.equal(sends().length, 3);
      assert.ok(ui.alert().includes(NETWORK_GENERIC_MESSAGE), `third failure not shown. ${ui.shown()}`);
    });

    await check('"Send without returning to this page" sends once, without the return URL, and reports its own outcome', async () => {
      await openSettings();
      stub.when('sendPasswordReset', rejectsWith(describe('auth/unauthorized-continue-uri')));
      await ui.click(sendButtonName());
      assert.ok(ui.has('Password reset email is temporarily unavailable'), ui.shown());
      assert.ok(!ui.findButton('Sending…'));
      assert.ok(!ui.has('Error code'), 'the raw code is not shown in production');
      const fallback = ui.findButton('Send without returning to this page');
      assert.ok(fallback, `fallback not offered. ${ui.shown()}`);
      assert.equal(ui.findButton('Send without returning to this page').disabled, false);
      stub.when('sendPasswordReset', resolvesWith(sentResult(ADDRESS, { via: 'server-request' })));
      await ui.click(fallback);
      assert.equal(sends().length, 2);
      assert.equal(sends()[1].args[0], ADDRESS);
      assert.equal(sends()[1].args[1].skipContinueUrl, true);
      assert.ok(ui.has('Password reset email sent to chanda@example.com'), ui.shown());
      assert.ok(!ui.findButton('Send without returning to this page'), 'the fallback disappears once it has been used');
    });

    await check('a failure that is not about the return URL is never sent a second way', async () => {
      await openSettings();
      stub.when('sendPasswordReset', rejectsWith(describe('auth/too-many-requests')));
      await ui.click(sendButtonName());
      assert.ok(!ui.findButton('Send without returning to this page'));
      assert.equal(sends().length, 1);
    });

    await check('?authDebug=1 shows the raw code next to the plain words — and only then', async () => {
      await openSettings({ url: '/settings?tab=password&authDebug=1' });
      stub.when('sendPasswordReset', rejectsWith(describe('auth/unauthorized-continue-uri')));
      await ui.click(sendButtonName());
      assert.ok(ui.has('Error code: auth/unauthorized-continue-uri'), ui.shown());
      assert.ok(ui.has('Password reset email is temporarily unavailable'), 'the plain sentence is still first');
    });

    await check('an unverified address is warned about before anything is sent, and the send still goes out', async () => {
      await openSettings({ user: passwordUser({ emailVerified: false }) });
      assert.ok(ui.has('This email address is not verified yet.'), ui.shown());
      stub.when('sendPasswordReset', resolvesWith(sentResult(ADDRESS)));
      await ui.click(sendButtonName());
      assert.equal(sends().length, 1);
      assert.ok(ui.has('Password reset email sent to'), ui.shown());
    });

    await check('a Google account is told there is no Seedwel Hub password, and nothing is sent', async () => {
      await openSection(googleUser());
      assert.ok(ui.has('This account signs in with Google, so there is no Seedwel Hub password to reset.'), ui.shown());
      assert.ok(ui.has('Your sign-in is managed elsewhere — your password there stays unchanged.'), ui.shown());
      assert.equal(sendButton(), null, 'no button that could only fail');
      assert.equal(ui.alert(), '', 'this is information, not an error');
      assert.equal(stub.calls.length, 0);
    });

    await check('a signed-in account with no email address is told what to do instead', async () => {
      await openSection({ uid: 'u3', email: '', providerData: [] });
      assert.ok(ui.has('This account has no email address, so a reset email cannot be sent. Add an email address in the Account tab, then try again.'), ui.shown());
      assert.equal(sendButton(), null);
      assert.equal(stub.calls.length, 0);
    });

    await check('an address that does not look valid is answered on the device, with no request', async () => {
      await openSection({ uid: 'u4', email: 'not-an-address', providerData: [{ providerId: 'password' }] });
      stub.when('sendPasswordReset', rejectsWith(describe('auth/invalid-email')));
      await ui.click(sendButtonName());
      assert.equal(sends().length, 0, 'no network request for an invalid address');
      assert.ok(ui.has('Please enter a valid email address and try again.'), ui.shown());
      assert.ok(ui.has('Correct it in the Account tab, then come back here.'), ui.shown());
      neverTheDeadEnd();
    });

    await check('a failure thrown by something unexpected is still answered in words, not a blank screen', async () => {
      await openSettings();
      stub.when('sendPasswordReset', rejectsWith(new Error('boom: internal detail')));
      await ui.click(sendButtonName());
      assert.ok(ui.alert().length > 20, ui.shown());
      assert.ok(!ui.has('boom'), 'the internal message is not shown');
      neverTheDeadEnd();
      assert.ok(sendButton(), ui.shown());
    });

    await check('a profile that could not be read no longer leaves Settings loading for ever', async () => {
      const user = passwordUser();
      stub.reset();
      quietDefaults();
      await ui.mount({ element: h(SettingsPage), url: '/settings?tab=password', user, profile: null });
      assert.ok(ui.has('We could not load your settings'), ui.shown());
      assert.ok(ui.has('Your account is signed in, but its profile could not be read on this device.'), ui.shown());
      assert.ok(!ui.has('Loading your settings'), 'no endless spinner');
      assert.ok(ui.findButton('Try Again'), ui.shown());
      neverTheDeadEnd();
      assert.equal(sends().length, 0);
    });

    await check('other tabs are untouched and the account tab still shows the address', async () => {
      await openSettings({ url: '/settings' });
      assert.ok(ui.has('chanda@example.com'), ui.shown());
      assert.equal(sendButton(), null, 'the send button belongs to the Password tab');
      neverTheDeadEnd();
    });
  });

  /* ======================================================================== */
  await group('FORGOT PASSWORD (signed out): THE LINK', async () => {
    // The forgot-password screen asks for a six-digit code first, and offers
    // a link instead (see the group below). These are the checks of the link:
    // each opens the screen's link half the way a person does — by pressing
    // \"Email me a reset link instead\" — and then does what it always did.
    await check('the screen offers the link beside the code, and its button opens the link request', async () => {
      await openForgot();
      assert.ok(ui.has('Reset password with a code'), ui.shown());
      assert.deepEqual(ui.buttons(), [CODE_BUTTON, LINK_INSTEAD], 'two ways to ask: a code, or a link instead');
      assert.equal(sends().length, 0, 'nothing is sent just by opening the screen');
      assert.equal(codeSends().length, 0);
      await ui.click(LINK_INSTEAD);
      assert.ok(ui.has('Reset your password'), ui.shown());
      assert.ok(ui.has(`We'll send it a link for choosing a new password.`) || ui.has(`We’ll send it a link for choosing a new password.`), ui.shown());
      assert.ok(ui.findButton(FORGOT_BUTTON), ui.shown());
      assert.ok(ui.findButton('Send me a six-digit code instead'), ui.shown());
      assert.ok(ui.has('For your privacy this page answers every request in the same words, whether or not an account exists for the address'), ui.shown());
      assert.ok(ui.has('if nothing arrives, there may be no Seedwel Hub account registered with it'), ui.shown());
      assert.equal(ui.findButton(FORGOT_BUTTON).disabled, false);
      assert.equal(sends().length, 0, 'nothing is sent by opening it either');
      // And back again, with the address that was typed still in the field.
      await ui.type('#fp-email', ADDRESS);
      await ui.click('Send me a six-digit code instead');
      assert.ok(ui.has('Reset password with a code'), ui.shown());
      assert.equal(ui.input('#fp-email').value, ADDRESS);
      assert.equal(ui.alert(), '');
      neverTheDeadEnd();
    });

    await check('an empty or mistyped address is answered on the device and never sent', async () => {
      await openForgot('/forgot-password', { withLink: true });
      await ui.submit();
      assert.ok(ui.alert().includes('Please enter the email address linked to your account.'), ui.shown());
      await sendAddress('nope');
      assert.ok(ui.alert().includes('Please enter a valid email address and try again.'), ui.shown());
      assert.equal(stub.calls.length, 0);
    });

    await check('a valid address sends exactly one request, trimmed and lower-cased, and names the destination', async () => {
      await openForgot('/forgot-password', { withLink: true });
      stub.when('sendPasswordReset', resolvesWith(sentResult('chanda@example.com')));
      await sendAddress('  Chanda@Example.com ');
      assert.equal(sends().length, 1, 'one tap, one request');
      assert.equal(sends()[0].args[0], 'chanda@example.com');
      assert.ok(ui.has('Password reset email sent to chanda@example.com. Please check your inbox.'), ui.shown());
      assert.ok(ui.has(PASSWORD_RESET_SPAM_HINT), ui.shown());
      assert.equal(ui.alert(), '');
      assert.equal(stub.notifications.length, 0, 'the signed-out screen does not write to any account');
    });

    await check('an address with no account gets the same answer in the same words, and the page says why', async () => {
      await openForgot('/forgot-password', { withLink: true });
      assert.ok(ui.has('For your privacy this page answers every request in the same words, whether or not an account exists for the address'), ui.shown());
      assert.ok(ui.has('if nothing arrives, there may be no Seedwel Hub account registered with it'), ui.shown());
      // The answer is for whichever address was asked about, as Firebase's is.
      stub.when('sendPasswordReset', async (address) => sentResult(address));
      await sendAddress('chanda@example.com');
      const known = ui.text().replaceAll('chanda@example.com', '<address>');
      await sendAddress('nobody@example.com');
      assert.ok(ui.has('Password reset email sent to nobody@example.com'), `the second address is named in the answer. ${ui.shown()}`);
      const unknown = ui.text().replaceAll('nobody@example.com', '<address>');
      assert.equal(unknown, known, 'the screen gives away whether an account exists');
      assert.equal(ui.alert(), '', 'no account is not reported as an error here');
    });

    await check('after a send the same address waits, but another address can be tried straight away', async () => {
      await openForgot('/forgot-password', { withLink: true });
      stub.when('sendPasswordReset', resolvesWith(sentResult('chanda@example.com')));
      await sendAddress('chanda@example.com');
      assert.ok(ui.has('Already sent. You can send another to this address in 60s.'), `the wait after a send is stated. ${ui.shown()}`);
      assert.ok(sendButton(), `the main button is on screen. ${ui.shown()}`);
      assert.equal(sendButton().disabled, false, 'the button itself stays usable, so a different address needs no wait');
      await ui.type('#fp-email', 'someone.else@example.com');
      assert.ok(!ui.has('Password reset email sent to chanda@example.com'), 'the answer to the previous address is cleared');
      assert.ok(sendButton(), `the button must be usable again for the new address. ${ui.shown()}`);
      assert.equal(sendButton().disabled, false);
      stub.when('sendPasswordReset', resolvesWith(sentResult('someone.else@example.com')));
      await ui.submit();
      assert.deepEqual(sends().map((call) => call.args[0]), ['chanda@example.com', 'someone.else@example.com']);
      assert.ok(ui.has('Password reset email sent to someone.else@example.com'), ui.shown());
    });

    const forgotFailures = [
      ['auth/too-many-requests', 'A reset email was requested very recently. Please wait a minute, then try again.'],
      ['auth/network-request-failed', NETWORK_GENERIC_MESSAGE],
      ['auth/operation-not-allowed', 'Password reset email is temporarily unavailable. Please try again later or contact support.'],
      ['auth/a-brand-new-code', RESET_UNAVAILABLE_MESSAGE],
    ];
    for (const [code, line] of forgotFailures) {
      await check(`a ${code} failure is explained in place, with a way to try again that works`, async () => {
        await openForgot('/forgot-password', { withLink: true });
        stub.when('sendPasswordReset', rejectsWith(describe(code)));
        await sendAddress('a@b.co');
        assert.ok(ui.alert().includes(line), ui.shown());
        neverTheDeadEnd();
        assert.ok(!NO_LEAK.test(ui.text()), `a raw code leaked on screen: ${ui.text()}`);
        const retryLabel = ui.findButton('Try again') ? 'Try again' : 'Try sending again';
        assert.ok(ui.findButton(retryLabel), `no way to try again. ${ui.shown()}`);
        const retry = ui.findButton(retryLabel);
        assert.equal(ui.findButton(retryLabel).disabled, false, 'the retry is usable');
        stub.when('sendPasswordReset', resolvesWith(sentResult('a@b.co')));
        await ui.click(retry);
        assert.equal(sends().length, 2);
        assert.ok(ui.has('Password reset email sent to a@b.co'), ui.shown());
        assert.equal(ui.alert(), '');
      });
    }

    await check('the same failure twice in a row is reported twice', async () => {
      await openForgot('/forgot-password', { withLink: true });
      stub.when('sendPasswordReset', rejectsWith(describe('auth/network-request-failed')));
      await sendAddress('a@b.co');
      await ui.click('Try again');
      assert.equal(sends().length, 2);
      assert.ok(ui.alert().includes(NETWORK_GENERIC_MESSAGE), ui.shown());
    });

    await check('a Google-only address is told so instead of being left waiting for a useless email', async () => {
      await openForgot('/forgot-password', { withLink: true });
      stub.when('sendPasswordReset', resolvesWith(sentResult('g@example.com')));
      stub.when('federatedProviderForEmail', async () => 'Google');
      await sendAddress('g@example.com');
      assert.ok(ui.has('This account signs in with Google. It has no Seedwel Hub password, so there is nothing to reset'), ui.shown());
      assert.ok(ui.has('Continue with Google'), ui.shown());
      assert.equal(ui.alert(), '', 'this is information, not an error');
    });

    await check('a failure of the \"which provider\" question does not turn a sent email into an error', async () => {
      await openForgot('/forgot-password', { withLink: true });
      stub.when('sendPasswordReset', resolvesWith(sentResult('a@b.co')));
      stub.when('federatedProviderForEmail', rejectsWith(new Error('offline')));
      await sendAddress('a@b.co');
      assert.ok(ui.has('Password reset email sent to a@b.co'), ui.shown());
      assert.equal(ui.alert(), '');
    });

    await check('a link sent from the first screen is reported on the link screen, and one that failed stays there with its reason', async () => {
      await openForgot();
      assert.ok(ui.findButton(LINK_INSTEAD), ui.shown());
      stub.when('sendPasswordReset', resolvesWith(sentResult(ADDRESS)));
      await ui.type('#fp-email', ADDRESS);
      await ui.click(LINK_INSTEAD);
      assert.deepEqual(sends().map((call) => call.args[0]), [ADDRESS], 'one tap, one request');
      assert.equal(codeSends().length, 0, 'a link was asked for, not a code');
      assert.ok(ui.has(`Password reset email sent to ${ADDRESS}. Please check your inbox.`), ui.shown());
      assert.equal(ui.input('#fp-email').value, ADDRESS, 'the address that was typed is still there');
      assert.equal(ui.alert(), '');
      // A link that could not be sent: the person stays where they were, with
      // the reason, and a way to try again. No other screen is put in front
      // of them.
      await openForgot();
      stub.when('sendPasswordReset', rejectsWith(describe('auth/network-request-failed')));
      await ui.type('#fp-email', ADDRESS);
      await ui.click(LINK_INSTEAD);
      assert.equal(sends().length, 1);
      assert.ok(ui.has('Reset password with a code'), ui.shown());
      assert.ok(ui.alert().includes(NETWORK_GENERIC_MESSAGE), ui.shown());
      assert.ok(ui.findButton('Try again'), `no way to try again. ${ui.shown()}`);
      assert.ok(!ui.has('Password reset email sent to'));
      neverTheDeadEnd();
    });

    await check('an address written into the address of the screen only fills the field in — nothing is sent to it by itself', async () => {
      // The reset screen sends people here with the address their link was
      // for. An address can be written into a link by anyone, so it is only
      // ever a filled-in field: it is on the screen before anything is sent,
      // and the request goes out when the person asks, for what they see.
      await openForgot(`/forgot-password?email=${encodeURIComponent('  Chanda@Example.com ')}`);
      assert.equal(ui.input('#fp-email').value, 'Chanda@Example.com');
      assert.equal(stub.calls.length, 0, 'nothing is sent by opening the screen');
      await ui.click(LINK_INSTEAD);
      assert.equal(sends().length, 0);
      stub.when('sendPasswordReset', async (address) => sentResult(address));
      await ui.click(FORGOT_BUTTON);
      assert.deepEqual(sends().map((call) => call.args[0]), ['Chanda@Example.com']);
      // Something that is not an address fills nothing in, and is never shown.
      for (const written of ['not-an-address', '%3Cscript%3E', `${ADDRESS}%20or%20someone.else@example.com`]) {
        await openForgot(`/forgot-password?email=${written}`);
        assert.equal(ui.input('#fp-email').value, '', `filled in from \"${written}\". ${ui.shown()}`);
        assert.ok(!ui.has('someone.else@example.com') && !ui.has('<script>'), ui.shown());
        assert.equal(stub.calls.length, 0);
      }
    });
  });

  /* ======================================================================== */
  await group('FORGOT PASSWORD (signed out): THE SIX-DIGIT CODE', async () => {
    // What the forgot-password screen has always been: a six-digit code by
    // email, and the new password typed beside it. The checks of the link are
    // in the group above.
    const sixBoxes = () => ui.document.querySelectorAll('.otp-input').length;
    const enterCode = async (digits) => {
      for (let index = 0; index < 6; index += 1) await ui.type(`[aria-label="Digit ${index + 1} of 6"]`, digits[index]);
    };
    const chooseWithCode = async (password) => {
      await ui.type('#fp-new-password', password);
      await ui.type('#fp-confirm-password', password);
      await ui.submit();
    };
    // From the code screen to the six boxes, for `address`.
    async function codeWasSent(address = ADDRESS) {
      await sendCodeFor(address);
      assert.ok(ui.input('[aria-label="Digit 1 of 6"]'), `no boxes for the code. ${ui.shown()}`);
    }

    await check('the screen asks for a code, and an empty or mistyped address is answered on the device and never sent', async () => {
      await openForgot();
      assert.ok(ui.has('Reset password with a code'), ui.shown());
      assert.ok(ui.has('Request a six-digit code by email, then choose a new password.'), ui.shown());
      assert.ok(ui.has('we’ll send a secure reset link instead'), ui.shown());
      assert.deepEqual(ui.buttons(), [CODE_BUTTON, LINK_INSTEAD]);
      await ui.submit();
      assert.ok(ui.has('Enter a valid email address.'), ui.shown());
      await ui.type('#fp-email', 'nope');
      await ui.click(CODE_BUTTON);
      assert.ok(ui.has('Enter a valid email address.'), ui.shown());
      await ui.type('#fp-email', 'two words@example.com');
      await ui.click(CODE_BUTTON);
      assert.ok(ui.has('Enter a valid email address.'), ui.shown());
      assert.equal(stub.calls.length, 0, 'no request was made for any of them');
      assert.equal(sends().length, 0);
    });

    await check('a valid address sends exactly one request for a code, trimmed, and the screen asks for the six digits', async () => {
      await openForgot();
      stub.when('requestPasswordResetOtp', async (address) => codeSentResult(`first-letter-${address.length}@example.com`));
      await codeWasSent('  Chanda@Example.com  ');
      assert.equal(codeSends().length, 1, 'one tap, one request');
      assert.equal(codeSends()[0].args[0], 'Chanda@Example.com', 'trimmed, and otherwise as it was typed');
      assert.equal(sends().length, 0, 'a code was asked for, not a link');
      assert.equal(sixBoxes(), 6);
      assert.ok(ui.has('We have sent a six-digit code to first-letter-18@example.com. Enter it below to choose a new password.'), ui.shown());
      assert.ok(ui.has('Code sent to first-letter-18@example.com'), ui.shown());
      assert.ok(ui.findButton('Set new password'), ui.shown());
      assert.ok(ui.findButton('Resend code in 60s'), 'the wait before another code is stated');
      assert.equal(ui.alert(), '');
      assert.equal(stub.notifications.length, 0, 'the signed-out screen does not write to any account');
      neverTheDeadEnd();
    });

    await check('while the code request is in flight the button cannot be pressed a second time', async () => {
      await openForgot();
      const release = stub.hold('requestPasswordResetOtp');
      await ui.type('#fp-email', ADDRESS);
      await ui.submit();
      assert.ok(ui.findButton('Sending…'), `no busy button. ${ui.shown()}`);
      assert.equal(ui.findButton('Sending…').disabled, true);
      assert.equal(ui.findButton(LINK_INSTEAD).disabled, true, 'nor can a link be asked for at the same moment');
      assert.ok(ui.has('Sending your reset email…'), ui.shown());
      await ui.click('Sending…', { force: true });
      assert.equal(codeSends().length, 1, 'a second tap during the request sends nothing');
      assert.equal(sends().length, 0);
      await ui.act(async () => {
        release(codeSentResult());
      });
      await ui.until(() => ui.input('[aria-label="Digit 1 of 6"]'), () => `the answer was never shown. ${ui.shown()}`, { timeout: 1500 });
      assert.equal(sixBoxes(), 6);
    });

    await check('the new password is checked on the device first, and only then is the code sent once with it', async () => {
      await openForgot();
      await codeWasSent();
      await enterCode('123456');
      await ui.type('#fp-new-password', 'short');
      await ui.type('#fp-confirm-password', 'short');
      assert.equal(ui.findButton('Set new password').disabled, false);
      await ui.submit();
      assert.ok(ui.has('Your password must be at least 6 characters long.'), ui.shown());
      await chooseWithCode('first-secret-1');
      await ui.type('#fp-confirm-password', 'second-secret-2');
      await ui.submit();
      assert.ok(ui.has('The passwords you entered do not match.'), ui.shown());
      assert.equal(codeConfirms().length, 0, 'nothing was sent for either');
      // Six digits, a password that is long enough, and the same twice: one
      // request, with the address the code was sent for.
      stub.when('confirmPasswordReset', async () => ({ ok: true, reset: true }));
      await ui.type('#fp-confirm-password', NEW_PASSWORD);
      await ui.submit();
      assert.equal(codeConfirms().length, 1, 'one tap, one request');
      assert.deepEqual(codeConfirms()[0].args[0], { email: ADDRESS, code: '123456', password: NEW_PASSWORD });
      assert.ok(ui.has('Your password has been reset. You can now sign in with your new password.'), ui.shown());
      assert.ok(ui.has('Your password has been updated. Sign in with your new password to continue.'), ui.shown());
      const back = ui.findLink('Back to sign in');
      assert.ok(back, JSON.stringify(ui.links()));
      assert.equal(back.getAttribute('href'), '/login');
      assert.equal(ui.alert(), '');
      assert.equal(sends().length, 0, 'a code reset sends no link');
    });

    await check('a wrong or expired code is explained in place, with the attempts that are left, and the form is ready to try again', async () => {
      const refusals = [
        ['invalid-code', 'That code is not correct. Check the email and try again.', 3],
        ['code-expired', 'That code has expired. Press Resend Code to get a new one.', undefined],
        ['too-many-attempts', 'Too many incorrect attempts. Press Resend Code to get a new code.', 0],
        ['reset-not-completed', 'The reset could not be completed. Press Resend Code and try again.', undefined],
        ['a-refusal-this-app-has-never-met', 'Could not reset the password. Please try again.', undefined],
      ];
      for (const [code, sentence, attemptsLeft] of refusals) {
        await openForgot();
        await codeWasSent();
        const message = sentence;
        stub.when('confirmPasswordReset', codeRefused(code, message, attemptsLeft === undefined ? {} : { attemptsLeft }));
        await enterCode('999999');
        await chooseWithCode(NEW_PASSWORD);
        const left = attemptsLeft === undefined ? '' : ` ${attemptsLeft} attempt${attemptsLeft === 1 ? '' : 's'} left.`;
        assert.ok(ui.has(`${sentence}${left}`), `${code}: ${ui.shown()}`);
        assert.ok(!NO_LEAK.test(ui.text()), `a raw code leaked on screen: ${ui.text()}`);
        assert.ok(ui.input('[aria-label="Digit 1 of 6"]'), `${code}: the boxes are still there to try again in. ${ui.shown()}`);
        assert.equal(ui.input('#fp-new-password').value, '', 'the password fields are cleared for the next try');
        assert.ok(!ui.has('Your password has been reset'), 'a refusal is never reported as a success');
        neverTheDeadEnd();
      }
    });

    await check('\"Resend Code\" asks for one more code, once, and a tap during the wait sends nothing', async () => {
      await openForgot();
      await codeWasSent();
      const wait = ui.findButton('Resend code in 60s');
      assert.ok(wait, ui.shown());
      assert.equal(wait.disabled, true, 'no second code while the first is fresh');
      await ui.click(wait, { force: true });
      assert.equal(codeSends().length, 1, 'a tap during the wait sends nothing');
      // The wait is over (the screen counts it down a second at a time; the
      // check lets the clock run its course).
      await ui.until(() => ui.findButton('Resend Code'), () => `the wait never ended. ${ui.shown()}`, { timeout: 70000, step: 250 });
      await enterCode('111111');
      stub.when('requestPasswordResetOtp', async (address) => codeSentResult('c••••@example.com'));
      await ui.click('Resend Code');
      assert.deepEqual(codeSends().map((call) => call.args[0]), [ADDRESS, ADDRESS], 'the same address, once more');
      assert.equal(ui.input('[aria-label="Digit 1 of 6"]').value, '', 'the boxes are emptied for the new code');
      assert.ok(ui.findButton('Resend code in 60s'), 'and the wait begins again');
    });

    await check('a code that could not be asked for is explained in plain words, in place, with no dead end', async () => {
      const failures = [
        ['auth/network-failed', 'Could not reach the password reset service. Check your connection and try again.'],
        ['auth/too-many-requests', 'Too many code requests. Please wait before requesting another code.'],
        ['auth/reset-send-failed', 'Could not send the reset code. Please try again.'],
      ];
      for (const [code, sentence] of failures) {
        await openForgot();
        stub.when('requestPasswordResetOtp', codeRefused(code, sentence, code === 'auth/too-many-requests' ? { retryIn: 45 } : {}));
        await ui.type('#fp-email', ADDRESS);
        await ui.click(CODE_BUTTON);
        assert.ok(ui.has(sentence), `${code}: ${ui.shown()}`);
        assert.ok(!NO_LEAK.test(ui.text()), `a raw code leaked on screen: ${ui.text()}`);
        assert.ok(ui.has('Reset password with a code'), 'the person stays where they were, with the address they typed');
        assert.equal(ui.input('#fp-email').value, ADDRESS);
        assert.equal(sends().length, 0, `${code}: a second email is not sent for this`);
        assert.ok(!ui.input('[aria-label="Digit 1 of 6"]'), 'no boxes for a code that was never sent');
        assert.ok(ui.findButton(LINK_INSTEAD), 'and the other way to a reset is still offered');
        neverTheDeadEnd();
      }
    });

    await check('too many code requests: the wait the server asked for is stated, and a tap during it sends nothing', async () => {
      await openForgot();
      stub.when('requestPasswordResetOtp', codeRefused('auth/too-many-requests', 'Too many code requests. Please wait before requesting another code.', { retryIn: 45 }));
      await ui.type('#fp-email', ADDRESS);
      await ui.click(CODE_BUTTON);
      assert.ok(ui.has('Too many code requests.'), ui.shown());
      assert.equal(ui.findButton(CODE_BUTTON).disabled, false, 'the button is not locked: a tap says how long is left');
      stub.when('requestPasswordResetOtp', async () => codeSentResult());
      await ui.click(CODE_BUTTON);
      assert.ok(ui.has('Too many code requests.'), ui.shown());
      assert.equal(codeSends().length, 1, 'a tap during the wait sends nothing');
      assert.ok(!ui.input('[aria-label="Digit 1 of 6"]'), 'and shows no boxes');
    });

    // When the mail service cannot send the code itself — it is not configured
    // on the server, or it could not deliver — the same request goes out as a
    // link from Firebase, by itself. Four things can come of that, and the
    // screen says each in its own words.
    await check('a code that cannot be delivered: a link is sent instead by itself, and the screen says so and asks for no code', async () => {
      for (const notConfigured of [true, false]) {
        await openForgot();
        stub.when('requestPasswordResetOtp', codeMailUnavailable(notConfigured));
        stub.when('sendLinkWhenCodeCouldNotBeSent', async (address) => ({ status: 'link-sent', via: 'firebase', maskedEmail: 'a••••@b.co', expiresInSeconds: 0, cooldownSeconds: 60 }));
        await ui.type('#fp-email', ADDRESS);
        await ui.click(CODE_BUTTON);
        assert.equal(codeSends().length, 1);
        assert.deepEqual(stub.callsTo('sendLinkWhenCodeCouldNotBeSent').map((call) => call.args[0]), [ADDRESS]);
        assert.ok(ui.has('Check your email'), ui.shown());
        assert.ok(ui.has('We sent a password reset link to a••••@b.co. Open the link to choose a new password.'), ui.shown());
        assert.ok(ui.findButton('Send another link in 60s'), 'and when another may be asked for');
        assert.ok(!ui.input('[aria-label="Digit 1 of 6"]'), 'no boxes for a code that was never issued');
        assert.ok(!ui.has('six-digit code to'), ui.shown());
        assert.equal(ui.alert(), '');
        assert.equal(sends().length, 0, 'the link went out through the one request for that, and not twice');
        neverTheDeadEnd();
      }
    });

    await check('a code that cannot be delivered, and a link that cannot be sent either: both reasons are on the screen, and there is a way on', async () => {
      for (const notConfigured of [true, false]) {
        await openForgot();
        stub.when('requestPasswordResetOtp', codeMailUnavailable(notConfigured));
        stub.when('sendLinkWhenCodeCouldNotBeSent', codeMailUnavailable(notConfigured));
        stub.when('sendPasswordReset', rejectsWith(describe('auth/network-request-failed')));
        await ui.type('#fp-email', ADDRESS);
        await ui.click(CODE_BUTTON);
        const said = notConfigured
          ? 'Password reset email is not configured on the server. Please contact support.'
          : CODE_MAIL_UNAVAILABLE;
        assert.ok(ui.has(said), `the reason the code could not be sent. ${ui.shown()}`);
        assert.ok(ui.alert().includes(NETWORK_GENERIC_MESSAGE), `the reason the link could not be sent either. ${ui.shown()}`);
        assert.ok(ui.findButton('Try again'), `no way to try again. ${ui.shown()}`);
        assert.equal(ui.findButton('Try again').disabled, false);
        assert.equal(ui.input('#fp-email').value, ADDRESS, 'the address is still there');
        assert.ok(!NO_LEAK.test(ui.text()), `a raw code leaked on screen: ${ui.text()}`);
        assert.ok(!ui.input('[aria-label="Digit 1 of 6"]'));
        neverTheDeadEnd();
        // The way on works: the link is asked for once more, and this time it goes.
        stub.when('sendPasswordReset', async (address) => sentResult(address));
        await ui.click('Try again');
        assert.equal(sends().length, 2);
        assert.ok(ui.has(`Password reset email sent to ${ADDRESS}. Please check your inbox.`), ui.shown());
        assert.equal(ui.alert(), '');
      }
    });

    await check('a code that cannot be delivered, and a link that goes out through the reset request: the usual notice, once', async () => {
      await openForgot();
      stub.when('requestPasswordResetOtp', codeMailUnavailable(false));
      stub.when('sendLinkWhenCodeCouldNotBeSent', codeMailUnavailable(false));
      stub.when('sendPasswordReset', async (address) => sentResult(address));
      await ui.type('#fp-email', ADDRESS);
      await ui.click(CODE_BUTTON);
      assert.deepEqual(sends().map((call) => call.args[0]), [ADDRESS], 'one request for the link');
      assert.ok(ui.has(`Password reset email sent to ${ADDRESS}. Please check your inbox.`), ui.shown());
      assert.ok(ui.has(PASSWORD_RESET_SPAM_HINT), ui.shown());
      assert.ok(!ui.has(CODE_MAIL_UNAVAILABLE), `the reason for the code has made way for the email that went out. ${ui.shown()}`);
      assert.equal(ui.alert(), '');
      assert.ok(ui.findButton(FORGOT_BUTTON), 'the screen of the reset link, where another can be asked for');
      neverTheDeadEnd();
    });

    await check('a code that cannot be delivered to an address Firebase will not mail: the person is told which, and is not sent a useless email', async () => {
      const refusals = [
        ['auth/invalid-email', 'Please enter a valid email address and try again.'],
        ['auth/user-not-found', 'No account was found with this email address. Check the address you registered with.'],
        ['auth/no-password-credential', 'This account signs in with a linked provider, so there is no password to reset.'],
        ['auth/operation-not-allowed', 'Password reset email is temporarily unavailable. Please try again later or contact support.'],
      ];
      for (const [code, sentence] of refusals) {
        await openForgot();
        stub.when('requestPasswordResetOtp', codeMailUnavailable(true));
        stub.when('sendLinkWhenCodeCouldNotBeSent', refuses(code));
        stub.when('sendPasswordReset', async (address) => sentResult(address));
        await ui.type('#fp-email', ADDRESS);
        await ui.click(CODE_BUTTON);
        assert.ok(ui.has(sentence), `${code}: ${ui.shown()}`);
        assert.equal(sends().length, 0, `${code}: nothing more was sent`);
        assert.ok(!ui.has('Password reset email sent to'), ui.shown());
        assert.ok(!NO_LEAK.test(ui.text()), `a raw code leaked on screen: ${ui.text()}`);
        assert.ok(ui.has('Reset password with a code'), 'the person stays where they were, with the address they typed');
        assert.equal(ui.input('#fp-email').value, ADDRESS);
        assert.ok(ui.findButton(CODE_BUTTON), 'and can try again');
        neverTheDeadEnd();
      }
    });

    await check('an unexpected failure of the code request is answered in words, not a blank screen', async () => {
      await openForgot();
      stub.when('requestPasswordResetOtp', rejectsWith(new Error('boom: internal detail')));
      await ui.type('#fp-email', ADDRESS);
      await ui.click(CODE_BUTTON);
      assert.ok(ui.has('Could not send the reset email. Please try again in a few minutes.'), ui.shown());
      assert.ok(!ui.has('boom'), 'the internal message is not shown');
      assert.ok(!ui.input('[aria-label="Digit 1 of 6"]'));
      neverTheDeadEnd();
    });

    await check('a finished code reset is announced for the log-in screen, once, in the same words as a link reset', async () => {
      await openForgot();
      assert.equal(announcedInThisPage(), false);
      await codeWasSent();
      await enterCode('246810');
      await chooseWithCode(NEW_PASSWORD);
      assert.ok(ui.has('Your password has been reset. You can now sign in with your new password.'), ui.shown());
      assert.equal(announcedInThisPage(), true, 'announced in this page');
      assert.equal(rulesNow.takeFinishedResetMessage(), PASSWORD_RESET_DONE_MESSAGE);
      assert.equal(announcedInThisPage(), false, 'and read once');
      // A refused code announces nothing.
      await openForgot();
      await codeWasSent();
      stub.when('confirmPasswordReset', codeRefused('invalid-code', 'That code is not correct. Check the email and try again.'));
      await enterCode('000000');
      await chooseWithCode(NEW_PASSWORD);
      assert.equal(announcedInThisPage(), false);
      assert.equal(rulesNow.takeFinishedResetMessage(), '');
    });
  });

  /* ======================================================================== */
  await group('THE RESET LINK (from the email)', async () => {
    await check('a valid code opens the form for that address, and nothing is changed yet', async () => {
      await openResetLink({ code: 'GOOD' });
      assert.ok(ui.has('Choose a new password'), ui.shown());
      assert.ok(ui.has(`Resetting the password for ${ADDRESS}.`), ui.shown());
      assert.deepEqual(stub.callsTo('verifyPasswordResetCode').map((call) => call.args[0]), ['GOOD']);
      assert.equal(stub.callsTo('completePasswordReset').length, 0);
      assert.deepEqual(ui.links().map((link) => link.href), ['/login']);
      assert.equal(ui.input('#rp-password').getAttribute('autocomplete'), 'new-password');
      assert.equal(ui.input('#rp-password').type, 'password');
    });

    await check('the form validates on the device and only then redeems the code once', async () => {
      await openResetLink({ code: 'GOOD' });
      stub.when('completePasswordReset', async () => {});
      await ui.submit();
      assert.ok(ui.alert().includes('Your password must be at least 6 characters long.'), ui.shown());
      await choosePasswords('abc', 'abc');
      assert.ok(ui.alert().includes('Your password must be at least 6 characters long.'), ui.shown());
      await choosePasswords(NEW_PASSWORD, `${NEW_PASSWORD}x`);
      assert.ok(ui.alert().includes('Passwords do not match.'), ui.shown());
      assert.equal(stub.callsTo('completePasswordReset').length, 0, 'nothing was sent for invalid input');
      await choosePasswords(NEW_PASSWORD, NEW_PASSWORD);
      assert.deepEqual(stub.callsTo('completePasswordReset').map((call) => call.args), [['GOOD', NEW_PASSWORD]]);
      assert.ok(ui.has('Password updated'), ui.shown());
      assert.ok(ui.has('Your password has been changed.'), ui.shown());
      assert.ok(ui.links().some((link) => link.href === PASSWORD_RESET_ROUTE), 'hands over to the log-in screen');
      assert.equal(stub.callsTo('logout').length, 1, 'the old session is ended');
    });

    await check('"Show" reveals both fields and is announced as a pressed toggle', async () => {
      await openResetLink({ code: 'GOOD' });
      assert.equal(ui.input('#rp-password').type, 'password');
      assert.equal(ui.input('#rp-confirm').type, 'password');
      await ui.click('Show');
      assert.equal(ui.input('#rp-password').type, 'text');
      assert.equal(ui.input('#rp-confirm').type, 'text');
      assert.equal(ui.findButton('Hide').getAttribute('aria-pressed'), 'true');
      await ui.click('Hide');
      assert.equal(ui.input('#rp-password').type, 'password');
    });

    await check('a password Firebase refuses is explained, and the link can still be used afterwards', async () => {
      await openResetLink({ code: 'GOOD' });
      stub.when('completePasswordReset', rejectsWith(describe('auth/weak-password')));
      await choosePasswords('password', 'password');
      assert.ok(ui.alert().includes('Please choose a password with at least 6 characters.'), ui.shown());
      assert.ok(ui.alert().includes('Your password has not been changed yet.'), ui.shown());
      assert.ok(!NO_LEAK.test(ui.text()), `a raw code leaked on screen: ${ui.text()}`);
      assert.ok(ui.has('Choose a new password'), 'still on the form');
      assert.equal(ui.findButton('Save new password').disabled, false);
      neverTheDeadEnd();
    });

    const badLinks = [
      ['auth/expired-action-code', 'This reset link has expired. Please request a new one.'],
      ['auth/invalid-action-code', 'This reset link has already been used or is not valid. Please request a new one.'],
      ['auth/a-brand-new-code', RESET_UNAVAILABLE_MESSAGE],
    ];
    for (const [code, line] of badLinks) {
      await check(`a link Firebase rejects with ${code} says why and offers a new one — signed out`, async () => {
        // A refusal, as Firebase gives it and as the app's Firebase module
        // hands it on to the screen.
        await openResetLink({ code: 'BAD', verify: refuses(code) });
        assert.ok(ui.has('This reset link cannot be used'), ui.shown());
        assert.ok(ui.has(line), ui.shown());
        assert.ok(!NO_LEAK.test(ui.text()), `a raw code leaked on screen: ${ui.text()}`);
        neverTheDeadEnd();
        const newLink = ui.findLink('Send me a new reset link');
        assert.ok(newLink && newLink.getAttribute('href') === '/forgot-password', JSON.stringify(ui.links()));
        assert.ok(ui.links().some((link) => link.href === '/login'), JSON.stringify(ui.links()));
        assert.equal(sends().length, 0);
      });
    }

    await check('a link without its code is answered on the device and never sent to Firebase', async () => {
      await openResetLink({ code: undefined });
      stub.when('verifyPasswordResetCode', async () => {
        throw new Error('must not be called');
      });
      assert.ok(ui.has('This reset link cannot be used'), ui.shown());
      assert.ok(ui.has('This reset link is incomplete. Please request a new one.'), ui.shown());
      assert.equal(stub.callsTo('verifyPasswordResetCode').length, 0);
      assert.ok(ui.findLink('Send me a new reset link'), ui.shown());
    });

    await check('a link that expires between opening the mail and saving is reported as such, and a fresh one goes to the address the link named', async () => {
      // Nobody is signed in. Firebase vouched for the link when the screen
      // was opened and named the address it was issued to, so when the code
      // turns out to be stale after the form was filled in, that address is
      // known — and a fresh link is one tap away, to that address.
      await openResetLink({ code: 'GOOD' });
      stub.when('completePasswordReset', refuses('auth/expired-action-code'));
      await choosePasswords(NEW_PASSWORD, NEW_PASSWORD);
      assert.ok(ui.has('This reset link cannot be used'), ui.shown());
      assert.ok(ui.has('This reset link has expired. Please request a new one.'), ui.shown());
      assert.ok(ui.has('Your new password was not saved.'), `the screen says what did not happen. ${ui.shown()}`);
      assert.equal(stub.callsTo('logout').length, 0);
      // The address is on the screen, next to the button that sends to it.
      const again = ui.findButton('Email me a new reset link');
      assert.ok(again, `a fresh link should be offered. ${ui.shown()}`);
      assert.equal(again.disabled, false);
      assert.equal(addressShownNextTo(), ADDRESS, `the address the email goes to is not on the screen. ${ui.shown()}`);
      stub.when('sendPasswordReset', async (address) => sentResult(address));
      await ui.click(again);
      assert.deepEqual(sends().map((call) => call.args[0]), [ADDRESS]);
      assert.ok(ui.has(`Password reset email sent to ${ADDRESS}. Please check your inbox.`), ui.shown());
      assert.ok(ui.has(PASSWORD_RESET_SPAM_HINT), ui.shown());
      assert.equal(ui.alert(), '', `a sent email is not reported as a failure: ${JSON.stringify(ui.alerts())}`);
    });

    await check('a link that was refused before it got here is told in plain words from the address alone', async () => {
      // The reset screen itself sends people to /reset-password?refused=used
      // when it wants to say why a link cannot be used. That is answered in
      // the words of Firebase's own refusal — and nothing else in an address
      // can make the screen say that a link has expired.
      for (const [word, sentence] of [
        ['expired', 'This reset link has expired. Please request a new one.'],
        ['used', 'This reset link has already been used or is not valid. Please request a new one.'],
      ]) {
        await openResetLink({ refusedInAddress: word });
        assert.ok(ui.has('This reset link cannot be used'), ui.shown());
        assert.ok(ui.has(sentence), `${word}: ${ui.shown()}`);
        assert.ok(!ui.has('Choose a new password'), 'there is no code, so there is no form');
        assert.equal(stub.callsTo('verifyPasswordResetCode').length, 0, 'nothing to ask Firebase about');
        assert.equal(sends().length, 0);
        await ui.clear();
      }
      // A word this app does not know is not a refusal: the screen says what
      // it says for any address without a code, and makes nothing up.
      await openResetLink({ refusedInAddress: 'anything-else' });
      assert.ok(ui.has('This reset link cannot be used'), ui.shown());
      assert.ok(!ui.has('This reset link has expired'), `an unknown word became "expired". ${ui.shown()}`);
      assert.ok(!ui.has('Choose a new password'));
      assert.equal(sends().length, 0);
    });

    await check('a session read that hangs does not hold a valid link on "Checking…" for long', async () => {
      stub.reset();
      quietDefaults();
      stub.signedInAs = null;
      stub.when('waitForAuthReady', () => new Promise(() => {}));
      // Looked at the moment it appears: Firebase has not answered yet.
      await ui.mount({ element: h(ResetPasswordPage, { user: null }), url: `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=GOOD`, user: null, settle: 0 });
      assert.ok(ui.has('Checking your reset link…'), `the link is checked before the session. ${ui.shown()}`);
      // The session read never returns. The link is used anyway: the link is
      // checked with Firebase alone, so the form appears without waiting for
      // the session at all.
      await ui.until(() => ui.has('Choose a new password'), () => `still stuck behind the session read. ${ui.shown()}`, { timeout: 1500 });
      assert.ok(ui.has('Choose a new password'), `still stuck behind the session read. ${ui.shown()}`);
      assert.ok(ui.has(`Resetting the password for ${ADDRESS}.`), ui.shown());
    });

    await check('a signed-in device can use a link that was mailed to a different address, and is told whose password it resets', async () => {
      const user = passwordUser({ email: 'someone.else@example.com' });
      await openResetLink({ code: 'GOOD', user });
      assert.ok(ui.has('Choose a new password'), ui.shown());
      assert.ok(ui.has(`Resetting the password for ${ADDRESS}.`), `the link decides the address, not the session. ${ui.shown()}`);
      assert.ok(!ui.has('Resetting the password for someone.else@example.com'), 'the session on this device is a different account');
      assert.equal(sends().length, 0);
    });

    await check('a link whose answer names no usable address still opens the form and never prints the answer itself', async () => {
      // Firebase answers a code check with the account's address. A stand-in, a
      // proxy or a future SDK that answers with something else must not put
      // "[object Object]" where the address goes.
      await openResetLink({ code: 'GOOD', verify: async () => ({ user: { email: ADDRESS } }) });
      assert.ok(ui.has('Choose a new password'), ui.shown());
      assert.ok(ui.has('Enter a new password for your Seedwel Hub account.'), `no address to show. ${ui.shown()}`);
      assert.ok(!ui.has('[object'), `the raw answer leaked onto the screen. ${ui.shown()}`);
      stub.when('completePasswordReset', async () => {});
      await choosePasswords(NEW_PASSWORD, NEW_PASSWORD);
      assert.ok(ui.has('Password updated'), ui.shown());
    });

    await check('a signed-in device whose link Firebase could not vouch for is pointed to the form instead of a one-tap resend', async () => {
      // Firebase rejects the link with an answer this app has never seen, so
      // it never vouched for the link and named no account. There is no
      // address a fresh link could be sent to; the screen does not fall back on
      // the session's own address but points to the form where it is typed.
      const user = passwordUser();
      stub.reset();
      quietDefaults();
      stub.signedInAs = user;
      ui.auth.currentUser = user;
      stub.when('verifyPasswordResetCode', async () => {
        throw describe('auth/a-brand-new-code');
      });
      await ui.mount({
        element: h(ResetPasswordPage, { user }),
        url: `${RESET_PASSWORD_PAGE}?mode=resetPassword&oobCode=JUNK`,
        user,
        profile: profileOf(user),
      });
      await ui.until(() => ui.has('This reset link cannot be used'), () => `the link was never refused. ${ui.shown()}`);
      assert.ok(!ui.has('Choose a new password'), `no form for a link Firebase could not vouch for. ${ui.shown()}`);
      assert.equal(ui.findButton('Email me a new reset link'), null, `nothing to send to. ${ui.shown()}`);
      const link = ui.findLink('Send me a new reset link');
      assert.ok(link, JSON.stringify(ui.links()));
      assert.equal(link.getAttribute('href'), '/forgot-password');
      assert.equal(sends().length, 0);
    });

    await check('a signed-in device whose link has expired is told why, sees the address, and is one tap from a fresh link', async () => {
      // Signed in, and the link in the old email has expired. Firebase refused
      // it, so the link itself named no account: the account is the one this
      // device is signed in with, and the screen shows its address.
      const user = passwordUser();
      await openResetLink({ code: 'OLD', user, verify: refuses('auth/expired-action-code') });
      assert.ok(ui.has('This reset link has expired. Please request a new one.'), ui.shown());
      assert.ok(ui.has('Use the most recent email'), ui.shown());
      const again = ui.findButton('Email me a new reset link');
      assert.ok(again, `no one-tap resend offered. ${ui.shown()}`);
      assert.equal(again.disabled, false);
      // The address the email will go to is on the screen before the tap.
      assert.equal(addressShownNextTo(), ADDRESS, `the address the email goes to is not on the screen. ${ui.shown()}`);
      assert.ok(ui.has(`A new link will be sent to ${ADDRESS}.`), ui.shown());
      stub.when('sendPasswordReset', async (address) => sentResult(address));
      await ui.click(again);
      // One request, for exactly the address that was shown.
      assert.deepEqual(sends().map((call) => call.args[0]), [ADDRESS]);
      assert.ok(ui.has(`Password reset email sent to ${ADDRESS}. Please check your inbox.`), ui.shown());
      assert.ok(ui.has(PASSWORD_RESET_SPAM_HINT), ui.shown());
      // Sent, and said so in place. The reason the old link could not be used
      // has made way for that: nothing on the screen is still an alert, and
      // the expired sentence is gone.
      assert.equal(ui.alert(), '', `a sent email is not reported as a failure: ${JSON.stringify(ui.alerts())}`);
      assert.ok(!ui.has('This reset link has expired'), `the old refusal is still on the screen. ${ui.shown()}`);
      // The button stays, for a second request should the first email not
      // arrive, and says where that one will go.
      const another = ui.findButton('Send another new link');
      assert.ok(another, `no way to ask once more. ${ui.shown()}`);
      assert.equal(another.disabled, false);
      assert.equal(addressShownNextTo(), ADDRESS);
    });

    await check('a stale link on a device signed in to another account is answered for the link\'s own account, and never with the session\'s address', async () => {
      // Signed in as one account. The link was good when it was opened, and
      // Firebase said it was issued to another; it then expired while the new
      // password was being saved. The fresh link is for the link's own account
      // — and the session's address is neither shown nor used.
      const user = passwordUser({ email: 'someone.else@example.com' });
      await openResetLink({ code: 'GOOD', user });
      assert.ok(ui.has(`Resetting the password for ${ADDRESS}.`), ui.shown());
      stub.when('completePasswordReset', refuses('auth/expired-action-code'));
      await choosePasswords(NEW_PASSWORD, NEW_PASSWORD);
      assert.ok(ui.has('This reset link cannot be used'), ui.shown());
      const button = ui.findButton('Email me a new reset link');
      assert.ok(button, `no one-tap resend offered. ${ui.shown()}`);
      assert.equal(addressShownNextTo(), ADDRESS, `the address next to the button is not the link's. ${ui.shown()}`);
      assert.ok(!ui.has('someone.else@example.com'), `the session's address has no business on this screen. ${ui.shown()}`);
      stub.when('sendPasswordReset', async (address) => sentResult(address));
      await ui.click(button);
      assert.deepEqual(sends().map((call) => call.args[0]), [ADDRESS]);
      assert.ok(ui.has(`Password reset email sent to ${ADDRESS}. Please check your inbox.`), ui.shown());
      assert.ok(!ui.has('someone.else@example.com'), `the session's address has no business on this screen. ${ui.shown()}`);
    });

    await check('the one-tap send goes only to an address that is on the screen — never to one written into the link', async () => {
      // Signed in as one account. The address of the screen names another
      // (`?email=…`), as a link someone was sent can. That address may only
      // fill in the forgot-password form: it is never shown as the account's,
      // and no email is ever sent to it from this screen.
      const user = passwordUser();
      const other = 'someone.else@example.com';
      for (const how of [{ code: 'OLD', refusal: 'auth/expired-action-code' }, { code: 'JUNK', refusal: 'auth/a-brand-new-code' }, { code: null }]) {
        stub.reset();
        quietDefaults();
        stub.signedInAs = user;
        ui.auth.currentUser = user;
        stub.when('verifyPasswordResetCode', how.refusal ? refuses(how.refusal) : async () => ADDRESS);
        await ui.mount({
          element: h(ResetPasswordPage, { user }),
          url: `${RESET_PASSWORD_PAGE}?email=${encodeURIComponent(other)}${how.code ? `&mode=resetPassword&oobCode=${how.code}` : ''}`,
          user,
          profile: profileOf(user),
        });
        await ui.until(() => ui.has('This reset link cannot be used'), () => `the link was never refused. ${ui.shown()}`);
        assert.ok(!ui.has(other), `an address from the address bar was shown as the account's. ${ui.shown()}`);
        const button = ui.findButton('Email me a new reset link');
        if (button) {
          // When there is a one-tap send, it is to the account this device is
          // signed in with, and that is the address written next to it.
          assert.equal(addressShownNextTo(), ADDRESS, ui.shown());
          stub.when('sendPasswordReset', async (address) => sentResult(address));
          await ui.click(button);
          assert.deepEqual(sends().map((call) => call.args[0]), [ADDRESS]);
          assert.ok(!ui.has(other));
        } else {
          assert.equal(sends().length, 0, 'nothing was sent');
        }
        await ui.clear();
      }
      // For a refusal this app does not know there is no one-tap send, and the
      // way to a new link leads to the form with the other address filled in —
      // where the person sees it, and confirms it before anything is sent.
      stub.reset();
      quietDefaults();
      stub.signedInAs = user;
      ui.auth.currentUser = user;
      stub.when('verifyPasswordResetCode', refuses('auth/a-brand-new-code'));
      await ui.mount({ element: h(ResetPasswordPage, { user }), url: `${RESET_PASSWORD_PAGE}?email=${encodeURIComponent(other)}&mode=resetPassword&oobCode=JUNK`, user, profile: profileOf(user) });
      await ui.until(() => ui.has('This reset link cannot be used'), () => `the link was never refused. ${ui.shown()}`);
      const link = ui.findLink('Send me a new reset link');
      assert.ok(link, JSON.stringify(ui.links()));
      assert.equal(link.getAttribute('href'), `/forgot-password?email=${encodeURIComponent(other)}`);
      assert.equal(sends().length, 0);
    });

    await check('a refused link on a device that is signed in to another account is still pointed to the form', async () => {
      // Firebase named no account, so there is no address to send to. The
      // session on this device is not used in its place.
      const user = passwordUser({ email: 'someone.else@example.com' });
      await openResetLink({ code: 'JUNK', user, verify: refuses('auth/a-brand-new-code') });
      assert.ok(ui.has('This reset link cannot be used'), ui.shown());
      assert.equal(ui.findButton('Email me a new reset link'), null, `nothing to send to. ${ui.shown()}`);
      const link = ui.findLink('Send me a new reset link');
      assert.ok(link, JSON.stringify(ui.links()));
      assert.equal(link.getAttribute('href'), '/forgot-password');
      assert.ok(!ui.has('someone.else@example.com'), `the session's address has no business on this screen. ${ui.shown()}`);
      assert.equal(sends().length, 0);
    });

    await check('a link check that did not get through can be tried again in one tap, and then opens the form', async () => {
      let offline = true;
      const user = passwordUser();
      await openResetLink({
        code: 'GOOD',
        user,
        verify: async () => {
          if (offline) throw describe('auth/network-request-failed');
          return ADDRESS;
        },
      });
      assert.ok(ui.has('This reset link cannot be used'), ui.shown());
      assert.ok(ui.has('No internet connection'), ui.shown());
      assert.ok(!ui.has('Choose a new password'), ui.shown());
      const retry = ui.findButton('Try again');
      assert.ok(retry, `no way to try the link again. ${ui.shown()}`);
      assert.equal(retry.disabled, false);
      offline = false;
      await ui.click(retry);
      await ui.until(() => ui.has('Choose a new password'), () => `the link was never checked again. ${ui.shown()}`);
      assert.ok(ui.has(`Resetting the password for ${ADDRESS}.`), ui.shown());
      assert.equal(stub.callsTo('verifyPasswordResetCode').length, 2);
      assert.equal(sends().length, 0);
    });

    await check('a fresh link that cannot be sent is explained, and the button works again at once', async () => {
      const user = passwordUser();
      await openResetLink({ code: 'OLD', user, verify: refuses('auth/expired-action-code') });
      assert.ok(ui.findButton('Email me a new reset link'), ui.shown());
      stub.when('sendPasswordReset', rejectsWith(describe('auth/too-many-requests')));
      await ui.click('Email me a new reset link');
      assert.ok(ui.has('A reset email was requested very recently. Please wait a minute, then try again.'), ui.shown());
      assert.ok(ui.findButton('Email me a new reset link'), ui.shown());
      assert.equal(ui.findButton('Email me a new reset link').disabled, false, `retry blocked after a failure. ${ui.shown()}`);
      assert.ok(!ui.has('Password reset email sent to'));
      stub.when('sendPasswordReset', async (address) => sentResult(address));
      await ui.click('Email me a new reset link');
      assert.deepEqual(sends().map((call) => call.args[0]), [ADDRESS, ADDRESS]);
      assert.ok(ui.has(`Password reset email sent to ${ADDRESS}.`), ui.shown());
      assert.equal(ui.alert(), '');
    });
  });

  /* ======================================================================== */
  await group('LOG IN AFTER THE RESET', async () => {
    // A new password is saved on the reset screen, the way a person does it:
    // the link from the email, the form, \"Save new password\". Answers what
    // came of it for this device: whether its sign-in was kept, or ended.
    async function finishReset({ linkTo = ADDRESS, user = null } = {}) {
      await openResetLink({ code: 'GOOD', user, verify: async () => linkTo });
      assert.ok(ui.has('Choose a new password'), `no form to choose a new password on. ${ui.shown()}`);
      assert.ok(ui.has(`Resetting the password for ${linkTo}.`), `the link was not vouched for ${linkTo}. ${ui.shown()}`);
      const signOutsBefore = stub.callsTo('logout').length;
      stub.when('completePasswordReset', async () => {});
      await choosePasswords(NEW_PASSWORD, NEW_PASSWORD);
      await ui.until(() => ui.has('Password updated'), () => `the new password was never saved. ${ui.shown()}`);
      return { keptSignIn: Boolean(user) && stub.callsTo('logout').length === signOutsBefore };
    }
    // Whether the reset screen's announcement is still waiting to be read.
    const announcedInThisPage = () => rulesNow.hasFinishedReset();

    await check('the log-in screen confirms the reset and lets the person type the new password at once', async () => {
      await finishReset();
      // The reset screen hands over to the log-in screen, and says so: the
      // address it points to carries nothing.
      const goOn = ui.findLink('Log in with your new password');
      assert.ok(goOn, ui.shown());
      assert.equal(goOn.getAttribute('href'), '/login');
      assert.ok(announcedInThisPage(), 'the reset screen has announced the finished reset');
      await openLogin(PASSWORD_RESET_ROUTE);
      assert.ok(ui.has('Your password has been reset. Sign in with your new password.'), ui.shown());
      assert.match(ui.statusText(), /Your password has been reset/);
      assert.equal(ui.input('#login-email').value, '');
      await ui.type('#login-email', ADDRESS);
      await ui.type('#login-password', NEW_PASSWORD);
      assert.equal(ui.input('#login-password').type, 'password');
      await ui.click('Show');
      assert.equal(ui.input('#login-password').type, 'text');
      assert.ok(ui.findLink('Forgot password?'), 'the way back to the reset screen is still there');
    });

    await check('the banner is shown once: it is the answer to a password that was just saved in this page', async () => {
      await finishReset();
      await openLogin('/login');
      assert.ok(ui.has(PASSWORD_RESET_DONE_MESSAGE), ui.shown());
      assert.ok(!announcedInThisPage(), 'the announcement has been read, and used up');
      await openLogin('/login');
      assert.ok(!ui.has('Your password has been reset'), `shown a second time. ${ui.shown()}`);
      // It is not kept for ever, either.
      announcePasswordResetDone({}, Date.now() - RESET_DONE_NOTICE_MS - 1000);
      await openLogin('/login');
      assert.ok(!ui.has('Your password has been reset'), `an old announcement was still shown. ${ui.shown()}`);
    });

    await check('a link that says \"the password has been reset\" gets no banner: the address cannot announce a reset', async () => {
      for (const url of [
        '/login?passwordReset=complete',
        '/login?passwordReset=complete&redirect=%2F',
        '/login?passwordReset=COMPLETE',
        '/login?passwordReset=complete%20',
        '/login?passwordReset=failed',
        '/login?passwordReset=1',
      ]) {
        await openLogin(url);
        assert.ok(!ui.has('Your password has been reset'), `${url} put a confirmation on the screen. ${ui.shown()}`);
        assert.ok(!ui.has('password has been changed'), `${url}. ${ui.shown()}`);
        // The old word is cleaned off the address; whatever else the address
        // said stays as it was.
        const withoutTheWord = url.includes('&redirect=%2F') ? '?redirect=%2F' : url.endsWith('passwordReset=complete') ? '' : url.slice('/login'.length);
        assert.equal(ui.location().search, withoutTheWord, `${url}: the old word is cleaned off the address, and nothing else is touched`);
        assert.ok(ui.has('Welcome back'), ui.shown());
        assert.equal(announcedInThisPage(), false, `${url} announced something`);
        await ui.clear();
      }
    });

    await check('a page that has just been loaded is not told that a password was reset', async () => {
      // The reset screen announced it — and then the page was loaded anew (a
      // reload, a link opened in a new tab). That page did not see the
      // password being saved, and says nothing about it.
      announcePasswordResetDone();
      const realGetEntries = globalThis.performance.getEntriesByType;
      try {
        globalThis.performance.getEntriesByType = (type) => (type === 'navigation' ? [{ type: 'reload' }] : realGetEntries.call(globalThis.performance, type));
        // The announcement of the line above is the one this reloaded page
        // meets; nothing else is announced.
        await openLogin('/login?passwordReset=complete', null, { announced: true });
      } finally {
        globalThis.performance.getEntriesByType = realGetEntries;
        // What was announced belongs to that reloaded page, and goes with it.
        forgetFinishedReset();
      }
      assert.ok(!ui.has('Your password has been reset'), `a reloaded page showed the banner. ${ui.shown()}`);
    });

    await check('the banner is also shown to a device that still holds an old session, and tells the truth about it', async () => {
      // Signed in to another account on this device. A reset link for
      // ADDRESS was mailed to that account and opened here; the password is
      // saved, and this device stays signed in to the other account.
      const other = passwordUser({ uid: 'u9', email: 'someone.else@example.com' });
      const onResetScreen = await finishReset({ linkTo: ADDRESS, user: other });
      assert.equal(onResetScreen.keptSignIn, true, 'the account of this device was signed out by mistake');
      assert.equal(stub.callsTo('logout').length, 0, 'the account of this device was signed out by mistake');
      assert.ok(ui.has(RESET_KEPT_OTHER_SESSION_MESSAGE), ui.shown());
      assert.ok(!ui.has('Your password has been reset.'), 'the usual sentence is not true on this device');
      // The log-in screen is reachable while that session is still there —
      // it would otherwise send a signed-in visitor home — and says the same.
      // The person is taken there from the reset screen itself, as the reset
      // screen's own link does, so that the page is the one in which the
      // password was saved. (The home screen is never drawn here: the log-in
      // screen may only send a visitor home when the reset was not just
      // announced — and it was. So the record of the app asking for it is
      // read instead.)
      assert.equal(ui.findLink('Log in with your new password')?.getAttribute('href'), '/login', ui.shown());
      await goToLoginInTheSamePage(PASSWORD_RESET_ROUTE, other);
      assert.equal(ui.location().pathname, '/login', `bounced away while signed in. ${ui.shown()}`);
      assert.deepEqual(ui.screensAskedFor(), [], `sent home although the reset was just announced. ${ui.shown()}`);
      assert.ok(ui.has(RESET_KEPT_OTHER_SESSION_MESSAGE), `kept signed-in visitor off the log-in screen although the reset was just announced. ${ui.shown()}`);
      assert.ok(!ui.has('Your password has been reset.'), `this device is still signed in. ${ui.shown()}`);
      // A device that is signed in and has reset nothing is sent home as
      // always — by the address too, old shape or not. That is looked at with
      // the app's own guard in place, in the next check.
      await ui.clear();
    });

    await check('a device that is signed in and has reset nothing is sent home from the log-in screen, by the address too, old shape or not', async () => {
      // Through the app's own guard for this screen (`PublicOnly`), not the
      // screen alone: it is the guard that sends a signed-in visitor home. The
      // home screen itself needs more of the app than these checks mount, so
      // it is recorded when the app asks for it and never drawn; what is read
      // is that the log-in form is no longer there, that the app asked for
      // the home screen, that the address says home and nothing about a
      // reset, and that this device is still signed in. The address in the
      // old shape of the confirmation is cleaned of its word first, as
      // anywhere.
      const other = passwordUser({ uid: 'u9', email: 'someone.else@example.com' });
      for (const [url, addressAfter] of [['/login', '/'], ['/login?passwordReset=complete', '/']]) {
        // (Whatever a check before this one announced is not this check's: a
        // page that has reset nothing has announced nothing.)
        forgetFinishedReset();
        await ui.clear();
        forgetFinishedReset();
        stub.reset();
        quietDefaults();
        stub.signedInAs = other;
        ui.auth.currentUser = other;
        ui.forgetScreensAskedFor();
        await ui.mount({ element: h(signedInAsTheAppRoutesIt), url, user: other, profile: profileOf(other) });
        await ui.until(() => ui.screensAskedFor().length > 0, () => `a signed-in visitor was not taken to the home screen. ${ui.shown()}`, { timeout: 2000 }).catch(() => {});
        // (The home screen, being loaded, takes a turn to arrive — and a little
        // more, when the machine is busy.)
        assert.ok(!ui.has('Welcome back') && ui.document.querySelector('form') === null, `${url} kept a signed-in device on the log-in screen. ${ui.shown()}`);
        assert.deepEqual(ui.screensAskedFor(), ['pages/HomePage.jsx'], `${url}: a signed-in visitor is taken to the home screen, once`);
        assert.equal(ui.location().pathname + ui.location().search, addressAfter, `${url}: the address afterwards`);
        assert.ok(!ui.has('Your password has been reset'), `${url} put a confirmation on the screen. ${ui.shown()}`);
        assert.ok(!ui.has('password has been changed'), `${url}. ${ui.shown()}`);
        assert.ok(!ui.has('still signed in to another account'), `${url}. ${ui.shown()}`);
        assert.equal(stub.callsTo('logout').length, 0, `${url}: the account of this device was signed out by mistake`);
        assert.equal(ui.auth.currentUser, other, `${url}: this device is still signed in`);
      }
    });

    await check('a device that signs in again after its own reset sees the usual sentence', async () => {
      const own = passwordUser();
      const onResetScreen = await finishReset({ user: own });
      assert.equal(onResetScreen.keptSignIn, false);
      assert.equal(stub.callsTo('logout').length, 1, 'the account whose password was changed is signed out');
      assert.ok(ui.has('Your password has been changed.'), ui.shown());
      assert.ok(!ui.has('still signed in to another account'), ui.shown());
      await openLogin(PASSWORD_RESET_ROUTE);
      assert.ok(ui.has(PASSWORD_RESET_DONE_MESSAGE), ui.shown());
      assert.ok(!ui.has('still signed in to another account'), ui.shown());
    });

    await check('without an announced reset the banner is absent, and a sign-in failure is explained, not swallowed', async () => {
      await openLogin('/login');
      assert.ok(!ui.has('Your password has been reset'));
      await ui.type('#login-email', ADDRESS);
      await ui.type('#login-password', 'wrong');
      stub.when('signIn', rejectsWith(Object.assign(new Error('Firebase: wrong'), { code: 'auth/wrong-password' })));
      await ui.submit();
      assert.ok(ui.alert().includes('Incorrect email/password. Please try again.'), ui.shown());
      assert.ok(!ui.has('Error code'), 'the raw code is not shown in production');
      neverTheDeadEnd();
      stub.when('signIn', rejectsWith(Object.assign(new Error('Firebase: new'), { code: 'auth/a-brand-new-code' })));
      await ui.submit();
      const alert = ui.alert();
      assert.ok(alert.length > 20, ui.shown());
      assert.ok(!alert.includes('auth/'), `raw code on screen: ${alert}`);
      assert.equal(ui.alerts().length, 1);
    });

    await check('the old address of the confirmation is recognised only to be cleaned away', async () => {
      assert.equal(new URL(PASSWORD_RESET_ROUTE, 'https://seedwelhub.vercel.app').search, '');
      assert.equal(isPasswordResetCompletion('?passwordReset=complete'), true);
      assert.equal(isPasswordResetCompletion('?passwordReset=complete&redirect=%2F'), true);
      assert.equal(isPasswordResetCompletion('?passwordReset=failed'), false);
      assert.equal(isPasswordResetCompletion(''), false);
      assert.equal(isPasswordResetCompletion(null), false);
      // Recognising it announces nothing.
      assert.equal(announcedInThisPage(), false);
      assert.equal(rulesNow.takeFinishedResetMessage(), '');
    });

    await check('a link aimed anywhere on the site is taken to the one screen that redeems its code', async () => {
      const rules = rulesNow;
      const { resetPasswordRouteFor, authActionRouteFor } = rules;
      const code = '?mode=resetPassword&oobCode=abc123';
      const at = (query) => `${RESET_PASSWORD_PAGE}?${new URLSearchParams(query)}`;
      assert.equal(resetPasswordRouteFor('/', code), at(code.slice(1)), 'arrived on the home page');
      assert.equal(resetPasswordRouteFor('/login', code), at(code.slice(1)), 'arrived on the log-in screen');
      assert.equal(resetPasswordRouteFor('/settings', `${code}&tab=password`), at(`${code.slice(1)}&tab=password`));
      assert.equal(resetPasswordRouteFor('/', '?mode=ResetPassword&oobCode=abc123'), at('mode=ResetPassword&oobCode=abc123'), 'a mail client that changes the case of the address');
      assert.equal(resetPasswordRouteFor('/', '?mode=resetPassword&oobCode=%20abc123%20'), at('mode=resetPassword&oobCode=abc123'), 'spaces around the code are ignored');
      assert.equal(authActionRouteFor('?mode=RESETPASSWORD&oobCode=abc123'), at('mode=resetPassword&oobCode=abc123'), 'one canonical address for the same link');
      assert.equal(authActionRouteFor('?mode=VerifyEmail&oobCode=%20abc123%20&lang=en'), '/verify-email?mode=verifyEmail&oobCode=abc123', 'the code travels trimmed, and nothing else does');
      assert.equal(authActionRouteFor('?mode=resetPassword'), '', 'no code, nothing to redeem');
      assert.equal(resetPasswordRouteFor(`${RESET_PASSWORD_PAGE}/`, code), '', 'already there');
      assert.equal(resetPasswordRouteFor('/', '?mode=resetPassword'), '', 'no code, nothing to redeem');
      assert.equal(authActionRouteFor(code), at(code.slice(1)));
    });
  });

  /* ======================================================================== */
  await group('A NEW ACCOUNT WHOSE VERIFICATION EMAIL COULD NOT BE SENT', async () => {
    await check('the account is not stranded: the screen says what happened and offers real ways forward', async () => {
      await openRegister();
      stub.when('requestVerificationOtp', rejectsWith(new Error('Could not reach the verification service.')));
      await register();
      assert.ok(ui.has('Your account is ready'), ui.shown());
      assert.ok(ui.has('the verification email could not be sent to new.user@example.com'), ui.shown());
      assert.equal(stub.toasts.length, 1);
      assert.match(stub.toasts[0].message, /Account created, but we could not send the verification email/);
      assert.ok(ui.findButton('Continue to Seedwel Hub'), ui.shown());
      assert.ok(ui.findButton('Try the verification code again'), ui.shown());
      assert.ok(ui.findButton('Send a password reset email instead'), ui.shown());
      assert.equal(ui.alert(), '', 'the account exists — this is not shown as a failed registration');
      neverTheDeadEnd();
    });

    await check('"Send a password reset email instead" sends once and reports the outcome in place', async () => {
      await openRegister();
      stub.when('requestVerificationOtp', rejectsWith(new Error('offline')));
      await register('New.User@Example.com');
      // Typed with capitals, as phones often do. The request that leaves the
      // device is for the same address, in the form Firebase stores it.
      stub.when('sendPasswordReset', async (address) => sentResult(address));
      await ui.click('Send a password reset email instead');
      assert.deepEqual(sends().map((call) => call.args[0]), ['new.user@example.com']);
      assert.ok(ui.has('Password reset email sent to new.user@example.com'), ui.shown());
      assert.ok(ui.has(PASSWORD_RESET_SPAM_HINT), ui.shown());
      assert.equal(ui.alert(), '');
    });

    await check('when that reset email fails too, the reason is on screen and both buttons stay usable', async () => {
      await openRegister();
      stub.when('requestVerificationOtp', rejectsWith(new Error('offline')));
      await register('new.user@example.com');
      stub.when('sendPasswordReset', rejectsWith(describe('auth/network-request-failed')));
      await ui.click('Send a password reset email instead');
      assert.ok(ui.alert().includes(NETWORK_GENERIC_MESSAGE), ui.shown());
      neverTheDeadEnd();
      assert.ok(ui.findButton('Try again'), ui.shown());
      assert.equal(ui.findButton('Try again').disabled, false);
      assert.ok(ui.findButton('Send a password reset email instead'), ui.shown());
      assert.equal(ui.findButton('Send a password reset email instead').disabled, false);
      stub.when('sendPasswordReset', resolvesWith(sentResult('new.user@example.com')));
      await ui.click('Try again');
      assert.equal(sends().length, 2);
      assert.ok(ui.has('Password reset email sent to'), ui.shown());
    });

    await check('an account that could not be created is told why, and no reset email is offered', async () => {
      await openRegister();
      stub.when('createUser', rejectsWith(Object.assign(new Error('Firebase: in use'), { code: 'auth/email-already-in-use' })));
      await register();
      assert.ok(ui.alert().includes('This email is already registered. Please log in instead.'), ui.shown());
      assert.equal(ui.findButton('Send a password reset email instead'), null);
      assert.equal(sends().length, 0);
    });

    await check('a normal registration still goes on to the verification code screen', async () => {
      await openRegister();
      await register();
      assert.equal(ui.location().pathname, '/verify-email');
      assert.equal(stub.toasts.length, 1);
      assert.match(stub.toasts[0].message, /Account created/);
      assert.equal(sends().length, 0);
    });
  });

  if (process.env.ONLY_GROUP && groupsRun === 0) throw new Error(`ONLY_GROUP \"${process.env.ONLY_GROUP}\" matches no group of checks`);
}
