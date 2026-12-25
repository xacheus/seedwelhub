import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  codeDeliveryUnavailable,
  requestPasswordResetOtp,
  sendLinkWhenCodeCouldNotBeSent,
  confirmPasswordReset,
  federatedProviderForEmail,
  getCurrentUser,
  isAccountRefusal,
  logout,
} from '../firebase/auth';
import usePasswordReset, { linkedPasswordProvider } from '../hooks/usePasswordReset';
import { ResetErrorNotice, ResetSentNotice } from '../components/auth/PasswordResetNotice';
import { announcePasswordResetByCode, isRetryableResetFailure, typedAddressOf } from '../utils/passwordReset';
import { RESET_TRY_AGAIN_MESSAGE } from '../utils/authErrors';

// Whether what was typed can be an email address at all. The same rule for
// both requests of this screen — a six-digit code, and a link — so the same
// address is sent for by either, and nothing is ever sent for one that is not.
const isAnAddress = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value ?? '').trim());
const VALID_ADDRESS_MESSAGE = 'Please enter a valid email address and try again.';

/** The same address, however it was typed (spaces, capitals). */
function isSameAddress(typed, address) {
  return String(typed ?? '').trim().toLowerCase() === String(address ?? '').trim().toLowerCase();
}

const OTP_LENGTH = 6;
const PASSWORD_MIN_LENGTH = 6;

/**
 * Reset password with a code.
 *
 * Codes are issued by api/send-reset-code.js and applied by
 * api/confirm-reset.js (which sets the new password on the Firebase Auth
 * record via the Admin SDK, only after the code is validated and consumed
 * server-side). If code delivery is unavailable, the request helper can send
 * Firebase's own reset link instead; the link-sent screen makes that choice
 * clear. This screen never decides a code reset on its own, never shows
 * browser alert pop-ups, and never opens an external browser or link.
 *
 * Beside the code, the same request can be answered with Firebase's own
 * reset LINK — the "Email me a reset link instead" button — for a person
 * who would rather open a link in their mail app than copy a six-digit code,
 * and as a second way through when the code itself cannot be sent. That link
 * goes out through the app's one reset request (`usePasswordReset`), the same
 * one Settings → Password uses: it names the destination, says what happened
 * in place, and always offers a way forward that works on any device.
 */
export default function ForgotPasswordPage() {
  const [searchParams] = useSearchParams();
  // The address of this screen can name the address a reset link was asked for
  // (`/forgot-password?email=…`) — the reset screen does when it sends someone
  // back here after refusing their link. It only ever fills the field in, so
  // the address does not have to be typed again: nothing is sent by itself, and
  // no email goes to an address that was not typed or confirmed here.
  const [email, setEmail] = useState(() => typedAddressOf(searchParams.toString()));
  const [step, setStep] = useState('request'); // request | reset | link-sent | link
  const [digits, setDigits] = useState(Array(OTP_LENGTH).fill(''));
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [sending, setSending] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [masked, setMasked] = useState('');
  const [message, setMessage] = useState(null); // { type, text }
  const [done, setDone] = useState(false);
  const inputsRef = useRef([]);

  // --- The link instead of the code (see the note at the top of this file) ---
  const showCode = import.meta.env.DEV || searchParams.get('authDebug') === '1';
  const [providerNote, setProviderNote] = useState(null);
  // `onSent` is deliberately not used: this screen must not reveal whether an
  // address has an account by doing extra work when it does.
  const reset = usePasswordReset();

  const handleEmailChange = (event) => {
    setEmail(event.target.value);
    // A new address is a new question: clear the answer to the previous one,
    // and the wait that followed it, so the form can be used straight away.
    if (event.target.value.trim().toLowerCase() === reset.state.email) return;
    setProviderNote(null);
    reset.reset();
  };

  // One tap: a reset LINK, asked for and reported like every reset email the
  // app sends. `quiet`: this screen confirms every request in the same words,
  // whether or not an account exists, so a failure is shown here rather than
  // also announced in the console.
  const sendLink = async (address, options = {}) => {
    const result = await reset.send(address, { user: null, quiet: true, ...options });
    return Boolean(result.sent);
  };

  const handleSendLink = async (event) => {
    if (event) event.preventDefault();
    setMessage(null);
    const typed = email.trim();
    if (!isAnAddress(typed)) {
      setMessage({ type: 'error', text: VALID_ADDRESS_MESSAGE });
      return;
    }
    setProviderNote(null);
    if (await sendLink(typed)) {
      setEmail(typed);
      setMessage(null);
      setStep('link');
    }
  };

  const handleLinkChange = () => {
    setStep('request');
    setMessage(null);
  };

  // Once a link has gone out — asked for here, or sent by itself because the
  // code could not be — a Google-only account is told so. Nobody is signed in
  // here, so that cannot be read from a provider list: Firebase is asked which
  // sign-in methods the address has. The question is optional — the email has
  // gone out already — and its answer is kept with the address it was asked
  // about, so a slow answer for one address can never be shown while another
  // address is on the screen.
  const linkSent = reset.sent && Boolean(reset.state.email);
  const linkSentAddress = linkSent ? reset.state.email : '';
  useEffect(() => {
    if (!linkSentAddress) return undefined;
    let active = true;
    linkedPasswordProvider(linkSentAddress, federatedProviderForEmail).then((note) => {
      if (active && note) setProviderNote(note);
    });
    return () => {
      active = false;
    };
  }, [linkSentAddress]);

  // The note is about one address. It is shown only while that address is the
  // one that was just sent to and is still in the field.
  const note =
    providerNote && linkSent && providerNote.email === reset.state.email && isSameAddress(email, providerNote.email)
      ? providerNote
      : null;

  // Anything that depends on the optional return URL gets a second route that
  // does without it, so a refused URL can never be the end of the road.
  const canRetry = isRetryableResetFailure(reset.error);
  const showFallback =
    canRetry && !reset.state.skipContinueUrl && reset.error.kindOfFailure !== 'rate-limit';
  const handleFallback = () => sendLink(reset.state.email || email, { skipContinueUrl: true });
  const handleLinkRetry = () => sendLink(reset.state.email || email);
  // The code could not be sent, and neither could a link, when it was tried
  // by itself (see `sendCode`): the sentence said once, above the reason the
  // link could not be sent either.
  const codeUnavailableText =
    reset.error && (reset.error.code === 'auth/otp-not-configured' || reset.error.code === 'auth/delivery-failed')
      ? reset.error.message
      : '';

  // Resend countdown.
  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  // Whether a request for a code is on its way, readable at once (the `sending`
  // state is only true from the next drawing of the screen on). One request
  // at a time, however close together the taps come.
  const codeRequestInFlight = useRef(false);
  const sendCode = useCallback(async (emailOverride) => {
    if (sending || cooldown > 0 || codeRequestInFlight.current) return;
    const destinationEmail = (typeof emailOverride === 'string' ? emailOverride.trim() : email).trim();
    // Answered on this device: an address that cannot be one is never sent.
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(destinationEmail)) {
      setMessage({ type: 'error', text: 'Please enter a valid email address and try again.' });
      return;
    }
    setProviderNote(null);
    // The screen is put on the code request, busy, before anything is asked:
    // that is the request the person made, and it is the one that reports.
    // (From the screen of a link that was sent, where "Send another link"
    // asks here, that screen makes way for the same.) The words of the answer
    // follow the answer: "sending" is on the button while the request is on
    // its way, and nothing else on the screen until it comes back.
    setStep('request');
    setMasked('');
    setMessage(null);
    codeRequestInFlight.current = true;
    setSending(true);
    try {
      const result = await requestPasswordResetOtp(destinationEmail);
      if (result.maskedEmail) setMasked(result.maskedEmail);
      setCooldown(result.cooldownSeconds || 60);
      setDigits(Array(OTP_LENGTH).fill(''));
      if (result.status === 'link-sent') {
        // Do not ask for a code that was never issued. Firebase's link flow
        // completes the reset in its own action page.
        setStep('link-sent');
        setMessage({
          type: 'success',
          text: `We sent a password reset link to ${result.maskedEmail || destinationEmail}. Open the link to choose a new password.`,
        });
        return;
      }
      setStep('reset');
      setMessage({
        type: 'success',
        text: `We have sent a six-digit code to ${result.maskedEmail || destinationEmail}. Enter it below to choose a new password.`,
      });
    } catch (error) {
      if (error.code === 'auth/too-many-requests') setCooldown(error.retryIn || 60);
      // The code could not be sent (the mail service is not configured, or
      // could not deliver it). That must not be the end of the road: the
      // same request goes out as a link from Firebase. When a link HAS gone
      // out, its notice stands alone here.
      if (codeDeliveryUnavailable(error)) {
        let link;
        try {
          link = await sendLinkWhenCodeCouldNotBeSent(destinationEmail, error);
        } catch (linkError) {
          // Firebase will not send a link for this account (no address of this
          // kind, or it signs in through another provider): say which, in the
          // words every device gets for it.
          if (isAccountRefusal(linkError) && linkError?.passwordReset?.message) {
            setMessage({ type: 'error', text: linkError.passwordReset.message });
            return;
          }
          // Neither the code nor a link could be sent. The screen of the
          // reset link says what happened, in place, and offers a way forward
          // on every device.
          if (await sendLink(destinationEmail)) {
            setEmail(destinationEmail);
            setCooldown(0);
            setStep('link');
            setMessage(null);
            return;
          }
        }
        if (link) {
          if (link.maskedEmail) setMasked(link.maskedEmail);
          setCooldown(link.cooldownSeconds || 60);
          setStep('link-sent');
          setMessage({
            type: 'success',
            text: `We sent a password reset link to ${link.maskedEmail || destinationEmail}. Open the link to choose a new password.`,
          });
          return;
        }
      }
      // The words of the failure, unless it carried none a person can read
      // (a failure thrown by something unexpected, say): then the safe line
      // every device gets for a reset email that could not be sent.
      const said = String(error?.message || '').trim();
      setMessage({ type: 'error', text: said || RESET_TRY_AGAIN_MESSAGE });
    } finally {
      codeRequestInFlight.current = false;
      setSending(false);
    }
  }, [email, sending, cooldown, sendLink]);

  const handleRequest = async (event) => {
    event.preventDefault();
    setMessage(null);
    const normalized = email.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      setMessage({ type: 'error', text: 'Enter a valid email address.' });
      return;
    }
    setEmail(normalized);
    await sendCode(normalized);
  };

  const setDigit = (index, value) => {
    const digit = value.replace(/\D/g, '').slice(-1);
    setDigits((prev) => {
      const next = [...prev];
      next[index] = digit;
      return next;
    });
    if (digit && index < OTP_LENGTH - 1) {
      inputsRef.current[index + 1]?.focus();
    }
  };

  const handleKeyDown = (index, event) => {
    if (event.key === 'Backspace' && !digits[index] && index > 0) {
      event.preventDefault();
      setDigits((prev) => {
        const next = [...prev];
        next[index - 1] = '';
        return next;
      });
      inputsRef.current[index - 1]?.focus();
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      inputsRef.current[index - 1]?.focus();
    } else if (event.key === 'ArrowRight' && index < OTP_LENGTH - 1) {
      event.preventDefault();
      inputsRef.current[index + 1]?.focus();
    }
  };

  const handlePaste = (event) => {
    const pasted = (event.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, OTP_LENGTH);
    if (!pasted) return;
    event.preventDefault();
    setDigits((prev) => {
      const next = [...prev];
      for (let i = 0; i < OTP_LENGTH; i += 1) next[i] = pasted[i] || '';
      return next;
    });
    inputsRef.current[Math.min(pasted.length, OTP_LENGTH - 1)]?.focus();
  };

  const code = useMemo(() => digits.join(''), [digits]);

  const handleReset = async (event) => {
    event.preventDefault();
    setMessage(null);
    if (code.length !== OTP_LENGTH) {
      setMessage({ type: 'error', text: 'Enter the six-digit code from your email.' });
      return;
    }
    if (password.length < PASSWORD_MIN_LENGTH) {
      setMessage({ type: 'error', text: 'Your password must be at least 6 characters long.' });
      return;
    }
    if (password !== confirm) {
      setMessage({ type: 'error', text: 'The passwords you entered do not match.' });
      return;
    }
    setResetting(true);
    setMessage({ type: 'info', text: 'Setting your new password…' });
    try {
      await confirmPasswordReset({ email: email.trim(), code, password });
      // The log-in screen says so once, in the same words as after a reset
      // link — announced here, in the page, and never in the address.
      announcePasswordResetByCode();
      // A session this device still held — a reset ends the account's sessions,
      // this one included — is let go of here as well, so that the device
      // really is signed out when the person goes on to log in.
      if (getCurrentUser()) await logout().catch(() => {});
      setDone(true);
      setMessage({ type: 'success', text: 'Your password has been reset. You can now sign in with your new password.' });
    } catch (error) {
      const attemptsLeft = Number.isFinite(error.attemptsLeft)
        ? ` ${error.attemptsLeft} attempt${error.attemptsLeft === 1 ? '' : 's'} left.`
        : '';
      setMessage({
        type: 'error',
        text: `${error.message || 'Could not reset the password.'}${attemptsLeft}`,
      });
      setDigits(Array(OTP_LENGTH).fill(''));
      setPassword('');
      setConfirm('');
      inputsRef.current[0]?.focus();
    } finally {
      setResetting(false);
    }
  };

  if (done) {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Password reset</h1>
        <p className="auth-card__subtitle">
          Your password has been updated. Sign in with your new password to continue.
        </p>
        <div className="form__msg form__msg--success">
          Your password has been reset. You can now sign in with your new password.
        </div>
        <Link className="btn btn--primary btn--block" to="/login">
          Back to sign in
        </Link>
        <div className="auth-card__alt">
          New to Seedwel Hub? <Link to="/register">Create an account</Link>
        </div>
      </div>
    );
  }

  if (step === 'link') {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Reset your password</h1>
        <p className="auth-card__subtitle">
          Enter the email address linked to your account. We&apos;ll send it a link for choosing a new password.
        </p>

        {linkSent && !note && (
          <ResetSentNotice email={reset.state.email} message={reset.state.message} className="mb-16" />
        )}
        {note && (
          <div className="form__msg form__msg--info mb-16" role="status">
            <strong>This account signs in with {note.provider}.</strong> It has no Seedwel Hub password, so
            there is nothing to reset — use “Continue with {note.provider}” on the log-in screen. If you were
            sent a reset link just now, you can ignore it.
          </div>
        )}
        {codeUnavailableText && (
          <p className="otp-message otp-message--error" role="status" aria-live="polite">
            {codeUnavailableText}
          </p>
        )}
        {reset.error && (
          <div className="mb-16">
            <ResetErrorNotice
              info={reset.error}
              showCode={showCode}
              sending={reset.sending}
              onRetry={canRetry ? handleLinkRetry : undefined}
              showFallback={showFallback}
              onFallback={handleFallback}
            />
          </div>
        )}
        {message ? (
          <p className={`otp-message otp-message--${message.type}`} role="status" aria-live="polite">
            {message.text}
          </p>
        ) : null}

        <form className="form" onSubmit={handleSendLink} noValidate>
          <div className="form__group">
            <label className="form__label" htmlFor="fp-email">Email</label>
            <input
              id="fp-email"
              type="email"
              className="form__input"
              value={email}
              onChange={handleEmailChange}
              placeholder="you@example.com"
              required
              autoComplete="email"
              inputMode="email"
              autoCapitalize="none"
              spellCheck="false"
              aria-describedby="fp-email-hint"
            />
            <p id="fp-email-hint" className="form__hint">
              Use the address you registered with. The link works once and expires shortly.
            </p>
          </div>
          <button type="submit" className="btn btn--primary btn--block" disabled={reset.sending}>
            {reset.sending ? 'Sending…' : 'Send Reset Email'}
          </button>
          {/* After a send the same address waits a moment (Firebase limits how
              often it will mail one address). The button stays usable: a tap says
              how long is left, and a different address needs no wait at all. */}
          {!reset.sending && reset.cooldown > 0 && (
            <p className="form__hint" role="status">
              Already sent. You can send another to this address in {reset.cooldown}s.
            </p>
          )}
        </form>

        <button type="button" className="btn btn--outline btn--block" onClick={handleLinkChange}>
          Send me a six-digit code instead
        </button>

        <p className="auth-card__alt">
          Your address is only used to send this email. For your privacy this page answers every request in the same
          words, whether or not an account exists for the address — if nothing arrives, there may be no Seedwel Hub
          account registered with it.
        </p>
        <div className="auth-card__alt">
          Remembered your password? <Link to="/login">Log in</Link>
        </div>
      </div>
    );
  }

  if (step === 'link-sent') {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Check your email</h1>
        <p className="auth-card__subtitle">
          We sent a password reset link to <strong>{masked || email}</strong>.
        </p>
        <p className="auth-card__subtitle">
          Open the link and choose a new password. If it does not arrive, check your spam folder.
        </p>

        {message ? (
          <p className={`otp-message otp-message--${message.type}`} role="status" aria-live="polite">
            {message.text}
          </p>
        ) : null}

        <button
          type="button"
          className="btn btn--outline btn--block"
          onClick={sendCode}
          disabled={sending || cooldown > 0}
        >
          {sending
            ? 'Sending…'
            : cooldown > 0
              ? `Send another link in ${cooldown}s`
              : 'Send another link'}
        </button>

        <div className="auth-card__alt">
          <Link to="/login">Back to sign in</Link>
        </div>
      </div>
    );
  }

  if (step === 'request') {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Reset password with a code</h1>
        <p className="auth-card__subtitle">
          Request a six-digit code by email, then choose a new password. If code delivery is unavailable, we’ll send a secure reset link instead.
        </p>

        {message ? (
          <p className={`otp-message otp-message--${message.type}`} role="status" aria-live="polite">
            {message.text}
          </p>
        ) : null}

        <form className="form" onSubmit={handleRequest}>
          <div className="form__group">
            <label className="form__label" htmlFor="fp-email">Email</label>
            <input
              id="fp-email"
              type="email"
              className="form__input"
              value={email}
              onChange={handleEmailChange}
              placeholder="you@example.com"
              required
              autoComplete="email"
              disabled={sending || reset.sending}
            />
          </div>
          <button type="submit" className="btn btn--primary btn--block" disabled={sending || reset.sending}>
            {sending ? 'Sending…' : 'Send six-digit code'}
          </button>
        </form>

        {/* The same request, answered with a link instead of a code. */}
        <button type="button" className="btn btn--outline btn--block" onClick={handleSendLink} disabled={sending || reset.sending}>
          {reset.sending ? 'Sending…' : 'Email me a reset link instead'}
        </button>

        <div className="auth-card__alt">
          Remembered your password? <Link to="/login">Back to sign in</Link>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-card">
      <h1 className="auth-card__title">Reset password with a code</h1>
      <p className="auth-card__subtitle">
        Enter the six-digit code from your email, then choose a new password.
      </p>

      {masked ? (
        <p className="otp-destination">
          Code sent to <strong>{masked}</strong>
        </p>
      ) : null}

      <form onSubmit={handleReset} noValidate>
        <div className="otp-inputs" onPaste={handlePaste}>
          {digits.map((digit, index) => (
            <input
              // eslint-disable-next-line react/no-array-index-key
              key={index}
              ref={(el) => { inputsRef.current[index] = el; }}
              className="otp-input"
              type="text"
              inputMode="numeric"
              autoComplete={index === 0 ? 'one-time-code' : 'off'}
              pattern="[0-9]*"
              maxLength={1}
              aria-label={`Digit ${index + 1} of ${OTP_LENGTH}`}
              value={digit}
              disabled={resetting}
              autoFocus={index === 0}
              onChange={(event) => setDigit(index, event.target.value)}
              onKeyDown={(event) => handleKeyDown(index, event)}
            />
          ))}
        </div>

        <div className="form__group" style={{ marginTop: 18 }}>
          <label className="form__label" htmlFor="fp-new-password">New password</label>
          <input
            id="fp-new-password"
            type="password"
            className="form__input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="At least 6 characters"
            autoComplete="new-password"
            disabled={resetting}
            required
          />
        </div>
        <div className="form__group">
          <label className="form__label" htmlFor="fp-confirm-password">Confirm new password</label>
          <input
            id="fp-confirm-password"
            type="password"
            className="form__input"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            placeholder="Repeat password"
            autoComplete="new-password"
            disabled={resetting}
            required
          />
        </div>

        {message ? (
          <p className={`otp-message otp-message--${message.type}`} role="status" aria-live="polite">
            {message.text}
          </p>
        ) : null}

        <button
          type="submit"
          className="btn btn--primary btn--block"
          disabled={resetting || code.length !== OTP_LENGTH || !password || !confirm}
          style={{ marginTop: 18 }}
        >
          {resetting ? 'Resetting…' : 'Set new password'}
        </button>
      </form>

      <div className="otp-meta">
        <span>Didn’t get the code? Check your spam folder.</span>
        <button
          type="button"
          className="btn btn--outline btn--sm"
          onClick={sendCode}
          disabled={sending || cooldown > 0}
        >
          {sending
            ? 'Sending…'
            : cooldown > 0
              ? `Resend code in ${cooldown}s`
              : 'Resend Code'}
        </button>
      </div>

      <div className="auth-card__alt">
        <Link to="/login">Back to sign in</Link>
      </div>
    </div>
  );
}
