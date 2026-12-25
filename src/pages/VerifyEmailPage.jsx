import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  getCurrentUser,
  logout,
  requestVerificationOtp,
  verifyVerificationOtp,
} from '../firebase/auth';
import { updateUser } from '../services/userService';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { queryValue } from '../utils/passwordReset';

const OTP_LENGTH = 6;

function fallbackMask(email) {
  const [local = '', domain = ''] = String(email || '').split('@');
  if (!local || !domain) return '••••••';
  return `${local.slice(0, 1)}${'•'.repeat(Math.max(3, Math.min(6, local.length - 1)))}@${domain}`;
}

/**
 * Six-digit OTP verification screen.
 *
 * Codes are issued by api/send-verification.js and validated server-side by
 * api/verify-code.js (which flips `emailVerified` on the Firebase Auth record).
 * This screen never decides verification on its own, never shows browser
 * alert pop-ups, and never opens an external browser or link.
 */
export default function VerifyEmailPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { showToast } = useToast();
  // The query of this address, read from the address itself (see LoginPage).
  const search = useLocation().search;
  const redirectTarget = queryValue(search, 'redirect') || '/dashboard';

  const [digits, setDigits] = useState(Array(OTP_LENGTH).fill(''));
  const [verifying, setVerifying] = useState(false);
  const [sending, setSending] = useState(false);
  const [cooldown, setCooldown] = useState(0);
  const [message, setMessage] = useState(null); // { type: 'info'|'success'|'error', text }
  const [masked, setMasked] = useState('');
  const [done, setDone] = useState(false);
  const inputsRef = useRef([]);
  const autoSendRef = useRef(false);

  const verified = done || Boolean(user?.emailVerified);

  // Resend countdown.
  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => setCooldown((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  const sendCode = useCallback(async () => {
    if (sending || cooldown > 0) return;
    setSending(true);
    setMessage({ type: 'info', text: 'Sending your verification code…' });
    try {
      const result = await requestVerificationOtp();
      if (result.status === 'already-verified') {
        setDone(true);
        setMessage({ type: 'success', text: 'Your email address is already verified.' });
        return;
      }
      if (result.maskedEmail) setMasked(result.maskedEmail);
      setCooldown(result.cooldownSeconds || 60);
      const target = result.maskedEmail || 'your email address';
      setMessage({
        type: 'success',
        text: `We have sent a six-digit verification code to ${target}.`,
      });
    } catch (error) {
      if (error.code === 'auth/too-many-requests') setCooldown(error.retryIn || 60);
      setMessage({
        type: 'error',
        text: error.message || 'Could not send the code. Please try again.',
      });
    } finally {
      setSending(false);
    }
  }, [cooldown, sending]);

  // After registration the code is already on its way (sent by RegisterPage
  // before navigating here). We only auto-send again when the previous attempt
  // failed, or when the user arrives without a fresh send (e.g. from Settings).
  useEffect(() => {
    if (!user || verified || autoSendRef.current) return;
    autoSendRef.current = true;
    setMasked((value) => value || fallbackMask(user.email));
    const failed = queryValue(search, 'emailSend') === 'failed';
    const autostart = queryValue(search, 'autostart') === '1';
    if (failed) {
      setMessage({ type: 'info', text: 'We could not send the code automatically. Sending a new one…' });
      sendCode();
    } else if (autostart) {
      sendCode();
    } else {
      setMessage({
        type: 'info',
        text: 'We have sent a six-digit verification code to your email address. Enter the code below to verify your account.',
      });
    }
  }, [user, verified, search, sendCode]);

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

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (code.length !== OTP_LENGTH) {
      setMessage({ type: 'error', text: 'Enter the six-digit code from your email.' });
      return;
    }
    setVerifying(true);
    setMessage({ type: 'info', text: 'Verifying…' });
    try {
      await verifyVerificationOtp(code);
      const current = getCurrentUser();
      if (current) {
        // Profile mirror (Firebase Auth is the source of truth and is already
        // updated server-side; AuthContext re-syncs from it as well).
        await updateUser(current.uid, { emailVerified: true }).catch(() => {});
      }
      setDone(true);
      setMessage({ type: 'success', text: 'Your email has been verified!' });
      showToast('Email verified successfully!', 'success');
      setTimeout(() => navigate(redirectTarget, { replace: true }), 1600);
    } catch (error) {
      const attemptsLeft = Number.isFinite(error.attemptsLeft) ? ` ${error.attemptsLeft} attempt${error.attemptsLeft === 1 ? '' : 's'} left.` : '';
      setMessage({
        type: 'error',
        text: `${error.message || 'Could not verify the code.'}${attemptsLeft}`,
      });
      setDigits(Array(OTP_LENGTH).fill(''));
      inputsRef.current[0]?.focus();
    } finally {
      setVerifying(false);
    }
  };

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  if (!user) {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Verify your email address</h1>
        <p className="auth-card__subtitle">
          Sign in to request a verification code and confirm your email address.
        </p>
        <Link className="btn btn--primary btn--block" to="/login">
          Go to Log In
        </Link>
      </div>
    );
  }

  if (verified) {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Email verified</h1>
        <p className="auth-card__subtitle">
          Your email address has been verified. You can continue to Seedwel Hub.
        </p>
        <button
          type="button"
          className="btn btn--primary btn--block"
          onClick={() => navigate(redirectTarget, { replace: true })}
        >
          Continue
        </button>
      </div>
    );
  }

  return (
    <div className="auth-card">
      <h1 className="auth-card__title">Verify your email address</h1>
      <p className="auth-card__subtitle">
        We have sent a six-digit verification code to your email address. Enter the code
        below to verify your account.
      </p>

      {masked ? (
        <p className="otp-destination">
          Code sent to <strong>{masked}</strong>
        </p>
      ) : null}

      <form onSubmit={handleSubmit} noValidate>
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
              disabled={verifying}
              autoFocus={index === 0}
              onChange={(event) => setDigit(index, event.target.value)}
              onKeyDown={(event) => handleKeyDown(index, event)}
            />
          ))}
        </div>

        {message ? (
          <p className={`otp-message otp-message--${message.type}`} role="status" aria-live="polite">
            {message.text}
          </p>
        ) : null}

        <button
          type="submit"
          className="btn btn--primary btn--block"
          disabled={verifying || code.length !== OTP_LENGTH}
          style={{ marginTop: 18 }}
        >
          {verifying ? 'Verifying…' : 'Verify Email'}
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

      {queryValue(search, 'optional') === '1' ? (
        <div className="auth-card__alt">
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => navigate(redirectTarget, { replace: true })}
          >
            Continue to Seedwel Hub without verifying
          </button>
        </div>
      ) : null}

      <div className="auth-card__alt">
        <button type="button" className="btn btn--ghost btn--sm" onClick={handleLogout}>
          Sign in with a different account
        </button>
      </div>
    </div>
  );
}
