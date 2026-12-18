import { useState, useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { sendVerificationEmail, isEmailVerified, getCurrentUser, friendlyAuthError, logout } from '../firebase/auth';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { updateUser } from '../services/userService';

export default function VerifyEmailPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectParam = searchParams.get('redirect');
  const destination = redirectParam?.startsWith('/') && !redirectParam.startsWith('//') ? redirectParam : '/';
  const { showToast } = useToast();
  const [status, setStatus] = useState(() => searchParams.get('emailSend') === 'failed' ? 'error' : 'idle'); // idle | sending | sent | error
  const [message, setMessage] = useState(() => (
    searchParams.get('emailSend') === 'failed'
      ? 'Your account was created, but we could not send the verification email. Check your connection and try sending it again.'
      : ''
  ));
  const [verified, setVerified] = useState(false);

  const refreshStatus = async () => {
    const current = getCurrentUser();
    if (!current) {
      setVerified(false);
      return false;
    }
    await current.reload().catch(() => {});
    const isVerified = isEmailVerified();
    setVerified(isVerified);
    if (isVerified && user) {
      await updateUser(user.uid, { emailVerified: true }).catch(() => {});
    }
    return isVerified;
  };

  useEffect(() => {
    refreshStatus();
    const interval = setInterval(refreshStatus, 4000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSend = async () => {
    setStatus('sending');
    setMessage('');
    try {
      await sendVerificationEmail();
      setStatus('sent');
      setMessage('Verification email sent. Check your Inbox — and your Spam/Junk folder too.');
    } catch (err) {
      setStatus('error');
      setMessage(friendlyAuthError(err));
    }
  };

  const handleRefresh = async () => {
    const ok = await refreshStatus();
    if (ok) {
      setMessage('Your email is verified!');
      showToast('Email verified successfully!', 'success');
      setTimeout(() => navigate(destination), 1200);
    } else {
      setMessage('Your email is not verified yet. Check your inbox and click the link.');
    }
  };

  const handleContinueSignedOut = async () => {
    await logout().catch(() => {});
    navigate('/login');
  };

  if (!user) {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Verify your email</h1>
        <p className="auth-card__subtitle">Please sign in to verify your email address.</p>
        <Link to="/login" className="btn btn--primary btn--block">Go to Log In</Link>
      </div>
    );
  }

  return (
    <div className="auth-card">
      <h1 className="auth-card__title">Check your email</h1>
      <p className="auth-card__subtitle">
        We've sent a verification link to <strong>{user.email}</strong>. Please
        check your <strong>Inbox</strong>. If you don't see it, check your{' '}
        <strong>Spam/Junk</strong> folder as well.
      </p>

      {/* Deliverability is the real fix (SPF/DKIM/DMARC on a custom sending
          domain — see README). Until that lands, telling people exactly where
          to look prevents most "I never got the email" support requests. */}
      <div className="verify-tips">
        <p className="verify-tips__title">Can't find it?</p>
        <ul className="verify-tips__list">
          <li>Search your mailbox for <strong>Seedwel Hub</strong>.</li>
          <li>Check the <strong>Spam</strong>, <strong>Junk</strong> or <strong>Promotions</strong> tab.</li>
          <li>Mark it <strong>Not spam</strong> so future emails reach your inbox.</li>
          <li>Wait a minute, then use <strong>Send Verification Email</strong> again.</li>
        </ul>
      </div>

      {verified ? (
        <div className="form__msg form__msg--success">Your email is verified. You're all set!</div>
      ) : (
        <>
          {status === 'sent' && <div className="form__msg form__msg--success">{message}</div>}
          {status === 'error' && <div className="form__msg form__msg--error">{message}</div>}
          {typeof message === 'string' && message && status !== 'sent' && status !== 'error' && (
            <div className="form__msg form__msg--info">{message}</div>
          )}
        </>
      )}

      <div className="stack mt-24">
        {verified ? (
          <Link to={destination} className="btn btn--primary btn--block">Continue to Seedwel Hub</Link>
        ) : (
          <>
            <button
              type="button"
              className="btn btn--primary btn--block"
              onClick={handleSend}
              disabled={status === 'sending'}
            >
              {status === 'sending' ? 'Sending…' : 'Send Verification Email'}
            </button>
            <button type="button" className="btn btn--secondary btn--block" onClick={handleRefresh}>
              Check / Refresh Status
            </button>
            <button type="button" className="btn btn--ghost btn--block" onClick={handleContinueSignedOut}>
              Sign In with Different Account
            </button>
          </>
        )}
      </div>
    </div>
  );
}
