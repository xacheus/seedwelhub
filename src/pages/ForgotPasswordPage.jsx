import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  requestPasswordResetOtp,
  confirmPasswordReset,
} from '../firebase/auth';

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
 */
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [step, setStep] = useState('request'); // request | reset | link-sent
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

  // Resend countdown.
  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const sendCode = useCallback(async (emailOverride) => {
    if (sending || cooldown > 0) return;
    const destinationEmail = typeof emailOverride === 'string' ? emailOverride.trim() : email;
    setSending(true);
    setMessage({ type: 'info', text: 'Sending your reset email…' });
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
      setMessage({
        type: 'error',
        text: error.message || 'Could not send the reset email. Please try again in a few minutes.',
      });
    } finally {
      setSending(false);
    }
  }, [email, sending, cooldown]);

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
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              required
              autoComplete="email"
              disabled={sending}
            />
          </div>
          <button type="submit" className="btn btn--primary btn--block" disabled={sending}>
            {sending ? 'Sending…' : 'Send six-digit code'}
          </button>
        </form>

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
