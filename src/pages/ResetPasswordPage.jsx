import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useLocation } from 'react-router-dom';
import {
  completePasswordReset,
  logout,
  passwordResetErrorInfo,
  sendPasswordReset,
  verifyResetCodeOfAnyMail,
  getCurrentUser,
  waitForAuthReady,
} from '../firebase/auth';
import { ResetErrorNotice } from '../components/auth/PasswordResetNotice';
import {
  describePasswordResetError,
  codeMailRefusalMessage,
  forgotPasswordPageWith,
  FORGOT_PASSWORD_PAGE,
  RESET_CODE_LINK_MODE,
  RESET_REFUSAL_PARAM,
  isActionCodeError,
  isKnownLinkRefusal,
  isPlausibleEmail,
  isRetryableResetFailure,
  linkRefusalFromAddress,
  PASSWORD_RESET_ROUTE,
  passwordResetSentMessage,
  PASSWORD_RESET_SPAM_HINT,
  queryValue,
  RESET_KEPT_OTHER_SESSION_MESSAGE,
  typedAddressOf,
  announcePasswordResetDone,
} from '../utils/passwordReset';
import Icon from '../components/Icon';

const MIN_PASSWORD_LENGTH = 6;
// Longest the screen waits for the stored session to show up after a new
// password was saved, so that the device can be signed out. The stored
// session can hang (private browsing, blocked storage); the confirmation
// must not wait for it longer than this.
const AUTH_READY_WAIT_MS = 1500;
// The address as plain text, whatever shape the answer came in. A screen that
// is waiting for an address (or was handed something that is not one) says
// nothing about it rather than printing "[object Object]".
const textOf = (value) => (typeof value === 'string' ? value.trim() : '');
// The address a link was issued to, as Firebase answers a check of the link:
// the answer itself when it is a piece of text, and nothing for any other
// shape of answer (an object, a number, nothing at all).
const addressOfAnswer = (answer) => (typeof answer === 'string' ? answer.trim() : '');

// Two email addresses, compared the way Firebase stores them: without regard
// to spaces around them or to capitals.
const sameAddress = (a, b) => {
  const left = textOf(a).toLowerCase();
  return left !== '' && left === textOf(b).toLowerCase();
};

// The second sentence of a screen whose link was refused for a reason this
// app knows: what is true of every link of that kind. Keyed by the code of
// the refusal. The sentence that says WHAT happened is the first line of the
// failure itself, the same words on every device.
const REFUSAL_REASONS = Object.freeze({
  'auth/expired-action-code': 'Reset links stop working after a short time.',
  'auth/invalid-action-code': 'Each reset link works once, and only the newest one is valid.',
});
// What a screen says about a link it has no reason of its own for: it cannot
// be used, and the newest email is the one to open.
const NEWEST_EMAIL_NOTE = 'Use the most recent email — the previous link stops working as soon as a newer one is sent.';

// Where a password-reset email lands.
//
// A reset mail contains a one-time code and brings the person back here in
// one of three ways:
//
//   * Firebase's own reset link carries the code (`oobCode`) and, in the
//     template's own words, a "continue URL" that returns the user to
//     Seedwel Hub. Until this screen existed, following such a link dropped
//     the person on the home screen (if they were still signed in) or on the
//     login screen, and the new password was set — or not set — on a Google
//     page that never told them whether it had worked. This screen consumes
//     the code in the app, on any device, and states the outcome.
//   * The code mail (see `sendPasswordResetByCode` in src/firebase/auth.js)
//     brings the person straight here: it carries no code for this screen to
//     redeem. The one-time code in that mail is a six-digit code that is
//     typed on the forgot-password screen, and the new password is chosen
//     there. This screen says so, and takes them to it with the address the
//     mail was sent to filled in.
//   * The link that was sent by itself because the code could not be mailed
//     (see `sendLinkWhenCodeCouldNotBeSent`) may already have been refused by
//     Firebase before it got here — it expired, or it was used. The check
//     that refused it brought the person here (see `resetLinkScreenForRefusedCode`),
//     and this screen answers it in the words of Firebase's own refusal.
export default function ResetPasswordPage({ user = null }) {
  // Read from the address as plain text. (The platform's `URLSearchParams`
  // is used nowhere on this path: `queryValue` in `utils/passwordReset` reads
  // the same query for the router and for the address bar, on every device.)
  const search = String(useLocation().search || '');
  const oobCode = queryValue(search, 'oobCode').trim();
  // The refusal of a link that this app itself named in the address (see
  // `linkRefusalFromAddress`). It is null unless the address names one.
  const addressRefusal = linkRefusalFromAddress(search);
  // The link from the code mail: it carries nothing to redeem here, and says
  // where its code IS used. Only this word of the address decides it — no
  // address, no code — so nobody can write a link that makes this screen send
  // an email to an address of their choosing (see `resendTo`).
  const linkFromCodeMail = queryValue(search, 'mode').trim().toLowerCase() === RESET_CODE_LINK_MODE.toLowerCase() && !addressRefusal;
  // A link whose code was refused before it got here, with the refusal named
  // in the address (see `resetLinkScreenForRefusedCode`): the answer is already
  // known, so the screen never says "Checking…" for it, not even for a moment.
  const refusedBefore = Boolean(addressRefusal) && queryValue(search, 'mode').trim() !== '';
  const showCode = import.meta.env.DEV || queryValue(search, 'authDebug') === '1';

  // Counts the times the person asked for the link to be checked again after
  // the check did not get through. Each count runs the check once more.
  const [attempt, recheck] = useState(0);
  const [phase, setPhase] = useState(
    refusedBefore ? 'invalid' : linkFromCodeMail ? 'code' : 'checking',
  ); // checking | ready | invalid | code | done
  // The address the link was issued to, as Firebase names it when it vouches
  // for the link. Empty for a link Firebase would not vouch for.
  const [linkEmail, setLinkEmail] = useState('');
  const [failure, setFailure] = useState(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // What came of the tap on "Email me a new reset link":
  // idle | sending | sent | error.
  const [resend, setResend] = useState({ status: 'idle' });
  // Set once Firebase has said the link itself cannot be used.
  const [linkUnusable, setLinkUnusable] = useState(false);
  // Whether the check of the link itself has had its answer. The one-tap send
  // appears only once it has: the screen does not guess.
  const [linkAnswered, setLinkAnswered] = useState(false);
  // Set once a new password is saved on a device that stays signed in to a
  // different account: the password of that account has not changed, and
  // neither this screen nor the log-in screen it leads to says otherwise.
  const [keptOtherSession, setKeptOtherSession] = useState(false);
  // Set when the check of the link did not get through at all (no network, a
  // project that could not be reached): the link may well be good.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  // The address to go back to when the link in hand was refused, known before
  // anything was sent: the forgot-password form names it in the address of
  // this screen. Empty otherwise.
  const [typedAddress, setTypedAddress] = useState('');
  const sendNoteRef = useRef(null);
  // Set once the link has been refused for a reason this app knows: it has
  // expired, or it was already used or is not valid. Every way a link can be
  // refused on this screen — when it is checked, when the password is saved
  // with it, or by the word in the address — notes the same fact here.
  const [linkRefused, setLinkRefused] = useState(false);

  // The address of the account on this device, when it has one that can be
  // written to: the router's `user` once it has loaded, otherwise whoever
  // Firebase says is signed in right now. (Right after a password is saved
  // here, that account has been signed out by this screen, as a reset
  // requires — and Firebase says so at once. The screen does not need to
  // remember it: see where a fresh link goes, below.)
  const sessionAccount = user || getCurrentUser() || null;
  const sessionAddress = isPlausibleEmail(sessionAccount?.email) ? String(sessionAccount.email).trim() : '';
  // The address a fresh link goes to, and whether one can be sent from this
  // screen at all. A reset email is sent from here in two cases only, and
  // never to an address that is not on the screen:
  //
  //   1. Firebase vouched for the link and named the address it was issued
  //      to. If the link can no longer be used — it expired, or was used in
  //      another tab, between opening the mail and saving the new password —
  //      the email goes to that same address. It is the one the screen already
  //      showed above the form as "Resetting the password for …", and it is
  //      shown again next to the button. Nobody needs to be signed in for
  //      this, and it makes no difference whether saving the new password
  //      ended the session of this device, as a reset does.
  //   2. Firebase refused the link itself for a reason this app knows (it has
  //      expired; it was already used or is not valid), so the link named no
  //      account, and this device is signed in: the account is the one of the
  //      session, which Firebase itself vouches for. The address is shown next
  //      to the button, and the email goes to exactly that address.
  //
  // In every other case there is no one-tap send: the screen points to the
  // forgot-password form, where the address is typed — filled in already when
  // the address of this screen names it. The address of a screen can be written
  // by anyone who writes a link, so it is never the address an email is sent
  // to, and never shown as the account's.
  const linkAddress = textOf(linkEmail);
  // Whether the link itself was refused for a reason this app knows, and
  // named no account of its own. Noted at the moment of the refusal, and only
  // then (see below): it is what makes a one-tap send possible on a device
  // that is signed in, and nothing in an address can note it.
  const [maySendToSession, setMaySendToSession] = useState(false);
  // The address a fresh link goes to, when the link itself named none and was
  // refused for a reason this app knows. It is the address of the session on
  // this device, as Firebase vouches for it now — not as it was when the link
  // was refused, which may have been before this device had read the session
  // it keeps: a session that is read late is then still the account a fresh
  // link goes to. Never an address taken from the address bar. The sentence
  // that shows it is on the screen next to the button, and the tap that sends
  // the email reads it back off the screen (see `handleResend`).
  const resendAddress = maySendToSession && isPlausibleEmail(sessionAddress) ? sessionAddress : '';
  // The reason a screen gives for a link that was refused for a reason this
  // app knows; null for any other failure.
  const refusalCode = String(failure?.code || '');
  // What is said about a six-digit code that could not be mailed, when the link
  // in hand was sent in its place and Firebase has now refused it as well (see
  // `verifyResetCodeOfAnyMail`). It is '' until the link has been checked, and
  // stays '' for every other link, and for this one wherever it was not sent
  // for that reason: nothing in an address can put a sentence here.
  const [codeMailFailed, setCodeMailFailed] = useState('');
  // A link that was good when it was opened and has gone stale by the time
  // the new password was saved: the screen says so, and offers a fresh link
  // for the same address.
  const wentStale = phase === 'invalid' && linkUnusable && linkAddress !== '';
  // Whether the session on this device is an account a fresh link may be sent
  // to. A link that Firebase vouched for names one, and only that account
  // qualifies — when it has named its address, that is the one a fresh link
  // goes to, whatever the session here. A link that Firebase refused names
  // none, and then it is the session alone that decides: the account Firebase
  // says is signed in here is the account a fresh link may be sent to.
  const sessionIsLinksAccount = sessionAddress !== '' && (linkAddress === '' || sameAddress(sessionAddress, linkAddress));
  // (The same two cases as above, in one place.) When the link itself named
  // its address, that is the one — there is nothing a session could add to
  // it, or take from it. Otherwise it is the address noted at the moment the
  // link was refused: the session's own.
  const addressAFreshLinkGoesTo = linkAddress || textOf(resendAddress);
  const maySendAFreshLink = linkAddress !== '' || sessionIsLinksAccount;
  const resendTo = addressAFreshLinkGoesTo;
  const canResend = linkUnusable && (linkAnswered || linkRefused) && resendTo !== '' && maySendAFreshLink;
  // What the address next to the button says. The email goes to exactly the
  // address this sentence shows — `handleResend` reads it off the screen. A
  // link that went stale while the password was being saved had already named
  // its address above the form ("Resetting the password for …"), and it is
  // shown again here all the same: the address is next to the button, always.
  const sendNote = canResend && resend.status !== 'sent' ? (
    <>
      A new link will be sent to <strong className="reset-address reset-address--for-link">{resendTo}</strong>.
    </>
  ) : null;
  const refusalReason = Object.prototype.hasOwnProperty.call(REFUSAL_REASONS, refusalCode) ? REFUSAL_REASONS[refusalCode] : null;
  // The forgot-password form can name, in the address of this screen, the
  // address a link was asked for. It is used for one thing only: the way back
  // to that form, filled in.
  const freshLinkForm = forgotPasswordPageWith(typedAddress);
  // The check of the link itself did not get through: trying again can help.
  const canRecheck = unconfirmed && Boolean(oobCode);
  // The address a link that went stale had been issued to, for the sentence
  // "The link was sent to …" on a screen that has no button (a fresh link is
  // on its way, say). When the button is there, the address next to it is the
  // only place it is written.
  const staleAddress = wentStale && !canResend ? linkAddress : '';

  // Check the code once. A missing code never reaches the network: it is
  // answered here, in the same words an unusable link gets. Otherwise Firebase
  // is asked about the code — it does not need this device's session, so the
  // stored session is not waited for at all: a session read that hangs
  // (private browsing, blocked storage) can never hold this screen on
  // "Checking…". The session matters only after a new password was saved,
  // and it is read there.
  //
  // What Firebase answers decides three things, and they are kept in three
  // plain pieces of state:
  //   `linkEmail`      the address the link was issued to — named only when
  //                    Firebase vouched for the link. Empty otherwise.
  //   `failure`        why the link cannot be used, in plain words.
  //   `linkUnusable`   Firebase said the link itself cannot be used.
  // Nothing in this effect depends on who is signed in or on where the
  // request comes from, and it is never started again by a re-render: it runs
  // once for each link in the address, and once more for each time the person
  // asks for the link to be checked again.
  useEffect(() => {
    let active = true;
    // Checking again starts from the beginning: nothing of the last answer is
    // kept on the screen while this one is on its way.
    setPhase('checking');
    setFailure(null);
    setUnconfirmed(false);
    setLinkUnusable(false);
    setLinkAnswered(false);
    setLinkRefused(false);
    setLinkEmail('');
    setMaySendToSession(false);
    setCodeMailFailed('');
    setTypedAddress('');
    const accept = (answer) => {
      if (!active) return;
      // The check answers with the address the link was issued to, or with
      // nothing usable. Whatever it answers, the form opens — and an answer
      // that is not a piece of text (a stand-in, a proxy, a future SDK) is
      // "nothing usable", never a screen that falls over.
      const address = textOf(answer);
      if (isPlausibleEmail(address)) {
        setLinkEmail(address);
        setPhase('ready');
      } else {
        // The link is good but names no address this screen can show (a
        // stand-in, a proxy, an answer in another shape). The form still
        // opens; there is simply nothing to write where the address goes.
        setLinkEmail('');
        setPhase('ready');
      }
    };
    const refuse = (error) => {
      if (!active) return;
      const info =
        error && error.code === 'auth/missing-action-code' ? describePasswordResetError(error) : passwordResetErrorInfo(error);
      // A refusal of the link itself — Firebase's own, or the one this app
      // named in the address — is noted as such. A fact about the answer,
      // attached here: the words of a failure can never produce it.
      const refusal = isKnownLinkRefusal(info);
      // The link was sent in place of a code that could not be mailed, and is
      // refused as well: say how it came to be sent. Only the check of this
      // very link can say so (see `verifyResetCodeOfAnyMail`).
      setCodeMailFailed(codeMailRefusalMessage(error));
      setFailure(refusal ? { ...info, linkRefused: true } : info);
      setUnconfirmed(isRetryableResetFailure(refusal ? { ...info, linkRefused: true } : info));
      setLinkUnusable(true);
      // The address a fresh link could be sent to on a signed-in device. It
      // is noted here, at the moment of the refusal, and only for a refusal
      // this app knows — and only when the link named no account of its own,
      // because an address the link itself named is the one that is used (see
      // `resendTo`), whoever is signed in here. (A link without its code, or a
      // refusal this app does not recognise, is answered without a one-tap
      // send, and neither notes an address.)
      setMaySendToSession(refusal && linkAddress === '');
      // A refusal of the link for a reason this app knows (and no other failure)
      // is what a fresh link in one tap is offered for (see `canResend`).
      setLinkRefused(refusal);
      // The check of the link has its answer now — unless this is a link
      // without its code, which was never checked with Firebase.
      setLinkAnswered(Boolean(oobCode));
      setPhase('invalid');
    };
    const run = async () => {
      // A link that came from the forgot-password form can name, in its own
      // address, the address the link was sent to. It is read here, before
      // anything is sent, and used for nothing but taking the person back.
      setTypedAddress(typedAddressOf(search));
      if (!oobCode) {
        // No code in the address. If this app has said why the link could not
        // be used, that is the answer — in the same words Firebase's own
        // refusal gets, so the same way out is offered. (A link from the code
        // mail is answered on the device too: see the 'code' phase.)
        if (addressRefusal) {
          // A refusal this app named in the address (see RESET_REFUSAL_PARAM):
          // the words of Firebase's own refusal of that kind, and the way on
          // every device gets after one. Nothing was asked of Firebase — there
          // is no code to ask about — and nothing in an address but the one
          // word can decide what is said here.
          setFailure({ ...addressRefusal, linkRefused: true });
          setUnconfirmed(false);
          setLinkUnusable(true);
          setLinkRefused(true);
          setLinkAnswered(false);
          setPhase('invalid');
          return;
        }
        if (linkFromCodeMail) return;
        const missing = Object.assign(new Error('The reset link has no code.'), { code: 'auth/missing-action-code' });
        refuse(missing);
        return;
      }
      let answer;
      try {
        answer = await Promise.resolve().then(() => verifyResetCodeOfAnyMail(oobCode));
      } catch (error) {
        // Firebase's answer to the check. A refusal of the link is told in
        // plain words like every other failure (see `refuse`).
        refuse(error);
        return;
      }
      accept(answer);
    };
    run();
    return () => {
      active = false;
    };
  }, [oobCode, attempt]);

  // After a new password is saved, every session on this device ends — a
  // reset signs the account out everywhere. The next screen is the log-in
  // form with the confirmation, never a stale session. A sign-out that does
  // not go through (no network) changes nothing about the outcome: the
  // password HAS been changed, and the screen says so.
  //
  // The return value says whether this device is still signed in to a
  // different account afterwards.
  const signOutAfterReset = async () => {
    let account = sessionAccount;
    if (!account) {
      // The router had not loaded its user yet: give the stored session a
      // moment to appear, then ask once more.
      await Promise.race([
        Promise.resolve()
          .then(() => waitForAuthReady())
          .catch(() => null),
        new Promise((resolve) => {
          setTimeout(resolve, AUTH_READY_WAIT_MS);
        }),
      ]);
      account = getCurrentUser() || null;
    }
    const signedInAddress = textOf(account?.email).toLowerCase();
    const resetAddress = textOf(linkEmail).toLowerCase();
    // Only the account whose password was just changed is signed out. A device
    // that is signed in to a different account keeps its session. (When this
    // device was signed in to that very account, it is signed out here, and
    // Firebase says so from now on: there is no session on this device any
    // more. The address the link was issued to is still known, and is what a
    // fresh link would go to, see `resendTo`.)
    if (!account || !resetAddress || signedInAddress === resetAddress) {
      await logout().catch(() => {});
      return false;
    }
    return true;
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setFormError('');
    if (password.length < MIN_PASSWORD_LENGTH) {
      setFormError(`Your password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
      return;
    }
    if (password !== confirm) {
      setFormError('Passwords do not match.');
      return;
    }
    setSaving(true);
    try {
      await completePasswordReset(oobCode, password);
    } catch (error) {
      const info = passwordResetErrorInfo(error);
      // A code can expire between opening the mail and pressing the button,
      // or have been used in another tab meanwhile. Firebase vouched for the
      // link before the form was shown and named the address it was issued to
      // (`linkEmail`), so there is nothing left to find out: the refusal is
      // known, it is the link itself that cannot be used, and a fresh one goes
      // to that same address in one tap (see `canResend`).
      if (isActionCodeError(error)) {
        // The same facts `refuse` notes when the link is checked, in the same
        // order: why it cannot be used; that it is the link itself, checked
        // with Firebase, that was refused for a reason this app knows; and
        // the address a fresh link goes to — the one the screen showed above
        // the form, because that is the address Firebase vouched the link for.
        setFailure({ ...info, linkRefused: true });
        setUnconfirmed(isRetryableResetFailure({ ...info, linkRefused: true }));
        setLinkUnusable(true);
        setLinkAnswered(true);
        setLinkRefused(isKnownLinkRefusal(info));
        setPhase('invalid');
      } else {
        setFormError(info.detail ? `${info.message} ${info.detail}` : info.message);
      }
      setSaving(false);
      return;
    }
    const otherSessionKept = await signOutAfterReset();
    // The log-in screen says so once — the usual sentence, or the one that is
    // true on a device that stays signed in to a different account. This is
    // announced here, in the page, and not in the address: a link can carry
    // an address, and must never be able to make the log-in screen say that a
    // password was reset.
    announcePasswordResetDone({ keptOtherSession: otherSessionKept });
    setKeptOtherSession(otherSessionKept);
    setSaving(false);
    setPhase('done');
  };

  // One tap on an unusable link: a fresh reset email, to the address shown
  // next to the button (see `canResend`). One request per tap; while it is on
  // its way the button cannot be pressed again. Never throws — the outcome is
  // either a sent email or a failure described in plain words, in place. Once
  // an email has gone out the reason the old link could not be used is taken
  // off the screen: it is no longer what the person needs to read, and a sent
  // email is never left standing next to a message saying that something
  // failed. The heading and the button stay, and say what is now true. The
  // address is taken from the screen itself at the moment of the tap: the
  // request goes out only for an address the person has in front of them.
  const handleResend = async () => {
    if (resend.status === 'sending' || !canResend) return;
    // It is read back off the sentence that names it, which the lines below
    // have just drawn. An email goes out only for an address the person has
    // in front of them, and it goes to exactly that address.
    let address = '';
    flushSync(() => setResend({ status: 'sending' }));
    const shown = sendNoteRef.current?.querySelector?.('.reset-address')?.textContent;
    // The address on the screen is compared with the one this screen decided
    // a fresh link goes to (see `resendTo`): the link's own address when the
    // link named one, otherwise the one noted at its refusal. (It used to be
    // compared with the noted address alone, which a link that went stale
    // while the password was being saved does not have — nobody was signed in
    // to note one — so the tap sent nothing at all.)
    if (isPlausibleEmail(shown) && sameAddress(shown, resendTo)) address = textOf(shown);
    if (!address) {
      flushSync(() => setResend({ status: 'idle' }));
      return;
    }
    try {
      const result = await sendPasswordReset(address, { user: null });
      const sentTo = textOf(result?.email) || address;
      setResend({ status: 'sent', email: sentTo, message: passwordResetSentMessage(sentTo) });
      setFailure(null);
      setUnconfirmed(false);
    } catch (error) {
      const info = error?.passwordReset?.message ? error.passwordReset : describePasswordResetError(error);
      setResend({ status: 'error', info });
    }
  };

  if (phase === 'checking') {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Reset your password</h1>
        <p className="auth-card__subtitle" role="status">Checking your reset link…</p>
      </div>
    );
  }

  // The link from the code mail. Nothing is checked and nothing is sent
  // from here: the code in that mail is typed on the forgot-password screen,
  // which is where this takes the person — with the address the mail was sent
  // to filled in, when the link names one. An address can be written into a
  // link by anyone, so it only ever fills the field in: the person sees it,
  // and nothing goes to it until they ask, on that screen.
  if (phase === 'code') {
    const formWithAddress = forgotPasswordPageWith(typedAddress);
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Use the code in your email</h1>
        <p className="auth-card__subtitle">
          This email has a six-digit code instead of a link. Open the email, type the code on the next screen and choose your new
          password there.
        </p>
        {formWithAddress !== FORGOT_PASSWORD_PAGE && (
          <p className="auth-card__subtitle">
            The form is filled in with <strong className="reset-address">{typedAddress}</strong>. If that is not your address,
            change it there before you send the code again.
          </p>
        )}
        <Link className="btn btn--primary btn--block mt-16" to={formWithAddress}>
          Enter the code from my email
        </Link>
        <div className="auth-card__alt">
          <Link to={PASSWORD_RESET_ROUTE}>Back to log in</Link>
        </div>
      </div>
    );
  }

  if (phase === 'invalid') {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">This reset link cannot be used</h1>
        <p className="auth-card__subtitle">
          Reset links work once and expire shortly after they are sent.
        </p>
        {/* The link that was sent by itself because a six-digit code could not
            be mailed: opening it late lands here, so it is said here how to
            ask for another one — in the words this app used for the code,
            which are already on every device that sends it. */}
        {codeMailFailed && (
          <p className="otp-message otp-message--error" role="status" aria-live="polite">
            {codeMailFailed}
          </p>
        )}
        {/* Once a fresh link has been sent, the reason the old one could not be
            used is no longer on the screen: the notice for the email that went
            out stands alone. If that email could not be sent, the reason is
            shown again, above the reason the new one could not be sent. */}
        {resend.status !== 'sent' && (
          <>
            <ResetErrorNotice info={failure} showCode={showCode} />
            {/* Why, in one more sentence: what is true of every link of the
                kind that was refused. Where there is no such reason — the link
                carried no code, or Firebase refused it in a way this app has
                never met — the screen says which email to open instead. When a
                fresh link can be sent from here, the sentence about the newest
                email is said as well, right under: it is the answer to "will
                this one work?", and it was on this screen for every refused
                link until the reason for the refusal was added. */}
            <p className="text-muted mt-16">{refusalReason || NEWEST_EMAIL_NOTE}</p>
            {refusalReason && canResend && <p className="text-muted mt-8">{NEWEST_EMAIL_NOTE}</p>}
          </>
        )}
        {wentStale && (
          <p className="text-muted mt-8">
            Your new password was not saved.
          </p>
        )}
        {/* On a signed-in device the account a fresh link goes to is named,
            as it is next to the button — whether or not the button can be
            there. */}
        {!canResend && sendNote}
        {/* A link that went stale: the address it was issued to, when the
            button that would send to it is not there (a fresh link has been
            sent already). A link that was refused without naming an address
            is followed by the sentence about the newest email whenever the
            one-tap send is not there to say where a new link goes. */}
        {(staleAddress || (!canResend && linkRefused && refusalReason)) && resend.status !== 'sent' && (
          <p className="text-muted mt-8">
            {staleAddress ? (
              <>
                The link was sent to <strong className="reset-address reset-address--was-sent-to">{staleAddress}</strong>.{' '}
              </>
            ) : null}
            {NEWEST_EMAIL_NOTE}
          </p>
        )}
        {sendNote && (
          <p className="text-muted mt-8 reset-note--for-link" ref={canResend ? sendNoteRef : null}>
            {sendNote}
          </p>
        )}

        {resend.status === 'sent' && (
          <div className="form__msg form__msg--success reset-result mt-16" role="status">
            <span className="reset-result__icon" aria-hidden="true"><Icon name="circleCheck" size={18} strokeWidth={2.2} /></span>
            <div>
              <p className="reset-result__title">{resend.message}</p>
              <p className="reset-result__text">{PASSWORD_RESET_SPAM_HINT}</p>
            </div>
          </div>
        )}
        {resend.status === 'error' && (
          <div className="mt-16">
            <ResetErrorNotice info={resend.info} showCode={showCode} />
          </div>
        )}

        {canResend ? (
          <>
            <button
              type="button"
              className="btn btn--primary btn--block mt-16"
              onClick={handleResend}
              disabled={resend.status === 'sending'}
            >
              {resend.status === 'sending'
                ? 'Sending…'
                : resend.status === 'sent'
                  ? 'Send another new link'
                  : 'Email me a new reset link'}
            </button>
            {canRecheck && (
              <button type="button" className="btn btn--outline btn--block mt-8" onClick={() => recheck((value) => value + 1)}>
                Try again
              </button>
            )}
            <div className="auth-card__alt">
              <Link to="/login">Back to log in</Link>
            </div>
          </>
        ) : (
          <>
            {canRecheck && (
              <button type="button" className="btn btn--primary btn--block mt-16" onClick={() => recheck((value) => value + 1)}>
                Try again
              </button>
            )}
            <Link className={canRecheck ? 'btn btn--outline btn--block mt-8' : 'btn btn--primary btn--block mt-16'} to={freshLinkForm}>
              Send me a new reset link
            </Link>
            <div className="auth-card__alt">
              <Link to="/login">Back to log in</Link>
            </div>
          </>
        )}
      </div>
    );
  }

  if (phase === 'done') {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Password updated</h1>
        <div className="form__msg form__msg--success reset-result" role="status">
          <span className="reset-result__icon" aria-hidden="true"><Icon name="circleCheck" size={18} strokeWidth={2.2} /></span>
          <div>
            <p className="reset-result__title">Your password has been changed.</p>
            <p className="reset-result__text">
              {keptOtherSession ? RESET_KEPT_OTHER_SESSION_MESSAGE : 'Sign in with your new password on the log-in screen.'}
            </p>
          </div>
        </div>
        <Link className="btn btn--primary btn--block mt-16" to={PASSWORD_RESET_ROUTE} replace>
          Log in with your new password
        </Link>
      </div>
    );
  }

  return (
    <div className="auth-card">
      <h1 className="auth-card__title">Choose a new password</h1>
      <p className="auth-card__subtitle">
        {linkEmail ? (
          <>Resetting the password for <strong className="reset-address">{linkEmail}</strong>.</>
        ) : (
          'Enter a new password for your Seedwel Hub account.'
        )}
      </p>

      {formError && (
        <div className="form__msg form__msg--error" role="alert">{formError}</div>
      )}

      <form className="form" onSubmit={handleSubmit} noValidate>
        <div className="form__group">
          <label className="form__label" htmlFor="rp-password">New password</label>
          <div className="password-field">
            <input
              id="rp-password"
              type={showPassword ? 'text' : 'password'}
              className="form__input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
              minLength={MIN_PASSWORD_LENGTH}
              autoComplete="new-password"
              aria-describedby="rp-password-hint"
            />
            <button
              type="button"
              className="password-field__toggle"
              onClick={() => setShowPassword((value) => !value)}
              aria-pressed={showPassword}
              aria-controls="rp-password rp-confirm"
            >
              {showPassword ? 'Hide' : 'Show'}
              <span className="sr-only"> password</span>
            </button>
          </div>
          <p className="form__hint" id="rp-password-hint">At least {MIN_PASSWORD_LENGTH} characters.</p>
        </div>
        <div className="form__group">
          <label className="form__label" htmlFor="rp-confirm">Confirm new password</label>
          <input
            id="rp-confirm"
            type={showPassword ? 'text' : 'password'}
            className="form__input"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="••••••••"
            required
            minLength={MIN_PASSWORD_LENGTH}
            autoComplete="new-password"
          />
        </div>
        <button type="submit" className="btn btn--primary btn--block" disabled={saving}>
          {saving ? 'Saving…' : 'Save new password'}
        </button>
      </form>

      <div className="auth-card__alt">
        Changed your mind? <Link to="/login">Log in</Link>
      </div>
    </div>
  );
}
