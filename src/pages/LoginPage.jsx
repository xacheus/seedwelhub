import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { signIn, authErrorInfo, getCurrentUser } from '../firebase/auth';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { GENERIC_AUTH_MESSAGE } from '../utils/authErrors';
import { isPasswordResetCompletion, publicScreenRedirect, queryValue, takeFinishedResetMessage, withoutResetCompletion } from '../utils/passwordReset';

export default function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  // The full description (message + kind + raw code) so the cause of a failure
  // is available to diagnostics instead of being lost in a catch block.
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  // The router's user is held in a note of its own, taken here while the
  // screen is drawn, and read in the press on \"Log In\". Asking for it there
  // instead — a moment after the address has changed and the bar has been
  // written — was a second answer for one press: the log-in screen stayed on
  // display, said \"Welcome back\" again, and the sentence about the unverified
  // address was never shown. One press, one answer, whichever screen is
  // drawn next.
  const signedInAs = useAuth().user || null;
  const sessionAtPress = useRef(null);
  const { showToast } = useToast();
  // The query of this address. It is read from the address itself, with the
  // same rules as every link from an account email (`src/utils/passwordReset.js`),
  // and not through `useSearchParams`, so what this screen shows never depends
  // on the device it is opened on. Where a sign-in goes afterwards is read
  // from it when the button is pressed.
  const search = useLocation().search;
  // The address this screen was drawn with. Taken here, while the screen is
  // drawn, and read in the press on \"Log In\" (see `handleSubmit`): where to
  // go after signing in is what the address said when the person looked at
  // this form, not what it has been turned into since.
  const addressWhenDrawn = useRef(String(search || ''));
  addressWhenDrawn.current = String(search || '');
  const redirectTo = queryValue(search, 'redirect');
  // The sentence that says the password was just reset. It is shown only when
  // the reset screen announced it in this very page, right after Firebase
  // accepted the new password (see `takeFinishedResetMessage`). Nothing in the
  // address of this screen can put it there: a link to
  // /login?passwordReset=complete used to show "Your password has been reset."
  // to anyone who opened it, and no longer does. An address in that old shape
  // is cleaned off once, below, and the form's focus is put in the first field
  // when it was.
  const [resetMessage, setResetMessage] = useState('');
  // Whether the address was in the old shape of the confirmation when this
  // screen appeared. Read once, then the screen renders without it.
  const [arrivedByOldLink] = useState(() => isPasswordResetCompletion(search));
  const emailField = useRef(null);
  useEffect(() => {
    const announced = takeFinishedResetMessage();
    setResetMessage(announced);
    // An address in the old shape is cleaned of its parameter, so that the
    // address bar never says "the password has been reset". When the reset
    // screen brought the person here itself a moment ago (it used to open
    // exactly this address), moving on is a client-side step and the
    // announcement above is still in memory; the cursor goes to the first
    // field, as it always did there. A link someone was sent to this address
    // arrives in a freshly loaded page: see `openedByReload` in the rules.
    if (arrivedByOldLink) {
      navigate(withoutResetCompletion(search), { replace: true });
      if (announced) emailField.current?.focus();
    }
    // A device that is signed in has no business on this form — unless a
    // reset was just announced in this page and the person is to read it
    // (publicScreenRedirect: the rule the router's own guard, `PublicOnly`,
    // applies before this screen is ever drawn; said here as well, in case
    // the form was reached without that guard). The old word, above, is
    // cleaned off the address before anything else happens.
    const home = publicScreenRedirect(Boolean(signedInAs));
    if (home) navigate(home, { replace: true });
    // Once, as this screen appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Show the underlying Firebase code only in development, or when the owner
  // explicitly asks for it with ?authDebug=1. Regular users only ever see the
  // friendly message.
  const showAuthDebug =
    import.meta.env.DEV || queryValue(search, 'authDebug') === '1';

  const handleSubmit = async (event) => {
    event.preventDefault();
    sessionAtPress.current = () => signedInAs;
    setError(null);
    setLoading(true);
    try {
      await signIn(email.trim(), password);
      const redirectTo = queryValue(addressWhenDrawn.current, 'redirect');
      const destination = redirectTo?.startsWith('/') && !redirectTo.startsWith('//') ? redirectTo : '/';
      const signedIn = sessionAtPress.current ? sessionAtPress.current() || getCurrentUser() : getCurrentUser();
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

      {resetMessage && (
        <div className="form__msg form__msg--success reset-result" role="status">
          {resetMessage}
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
            ref={emailField}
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
          <div className="password-field">
            <input
              id="login-password"
              type={showPassword ? 'text' : 'password'}
              className="form__input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
              autoComplete="current-password"
            />
            <button
              type="button"
              className="password-field__toggle"
              onClick={() => setShowPassword((value) => !value)}
              aria-pressed={showPassword}
              aria-controls="login-password"
            >
              {showPassword ? 'Hide' : 'Show'}
              <span className="sr-only"> password</span>
            </button>
          </div>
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
