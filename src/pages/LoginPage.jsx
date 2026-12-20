import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { signIn, authErrorInfo, getCurrentUser } from '../firebase/auth';
import { useToast } from '../contexts/ToastContext';
import { GENERIC_AUTH_MESSAGE } from '../utils/authErrors';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // The full description (message + kind + raw code) so the cause of a failure
  // is available to diagnostics instead of being lost in a catch block.
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTo = searchParams.get('redirect');
  const { showToast } = useToast();

  // Show the underlying Firebase code only in development, or when the owner
  // explicitly asks for it with ?authDebug=1. Regular users only ever see the
  // friendly message.
  const showAuthDebug =
    import.meta.env.DEV || searchParams.get('authDebug') === '1';

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await signIn(email.trim(), password);
      const destination = redirectTo?.startsWith('/') && !redirectTo.startsWith('//') ? redirectTo : '/';
      const signedIn = getCurrentUser();
      // Unverified accounts keep their existing access (verification is not a
      // gate in the current security policy), but they get the professional
      // request-a-code screen once — with a clear option to continue anyway.
      if (signedIn && !signedIn.emailVerified) {
        showToast('Welcome back! Your email address is not verified yet.', 'info');
        const params = new URLSearchParams({ autostart: '1', optional: '1' });
        if (redirectTo?.startsWith('/') && !redirectTo.startsWith('//')) {
          params.set('redirect', redirectTo);
        }
        navigate(`/verify-email?${params.toString()}`);
        return;
      }
      showToast('Welcome back to Seedwel Hub!', 'success');
      navigate(destination);
    } catch (err) {
      setError(authErrorInfo(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-card">
      <h1 className="auth-card__title">Welcome back</h1>
      <p className="auth-card__subtitle">Log in to your Seedwel Hub account.</p>

      {searchParams.get('passwordReset') === 'complete' && (
        <div className="form__msg form__msg--success" role="status">
          Your password has been reset. Sign in with your new password.
        </div>
      )}
      {error && (
        <div className="form__msg form__msg--error" role="alert">
          {error.message || GENERIC_AUTH_MESSAGE}
          {showAuthDebug && error.code && (
            <p className="form__msg__detail">Error code: {error.code}</p>
          )}
        </div>
      )}

      <form className="form" onSubmit={handleSubmit}>
        <div className="form__group">
          <label className="form__label" htmlFor="login-email">Email</label>
          <input
            id="login-email"
            type="email"
            className="form__input"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            required
            autoComplete="email"
          />
        </div>
        <div className="form__group">
          <label className="form__label" htmlFor="login-password">Password</label>
          <input
            id="login-password"
            type="password"
            className="form__input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            required
            autoComplete="current-password"
          />
        </div>
        <button type="submit" className="btn btn--primary btn--block" disabled={loading}>
          {loading ? 'Logging in…' : 'Log In'}
        </button>
      </form>

      <div className="auth-card__alt">
        <Link to="/forgot-password">Forgot password?</Link>
      </div>
      <div className="auth-card__alt">
        Don't have an account? <Link to={redirectTo ? `/register?redirect=${encodeURIComponent(redirectTo)}` : '/register'}>Create one</Link>
      </div>
    </div>
  );
}
