import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  createUser,
  friendlyAuthError,
  logout,
  requestVerificationOtp,
  syncProfile,
} from '../firebase/auth';
import usePasswordReset from '../hooks/usePasswordReset';
import { isRetryableResetFailure } from '../utils/passwordReset';
import { ResetErrorNotice, ResetSentNotice } from '../components/auth/PasswordResetNotice';
import { ensureUserDocument } from '../services/userService';
import { uploadImageToCloudinary } from '../cloudinary/upload';
import { useToast } from '../contexts/ToastContext';
import { COUNTRY_OPTIONS } from '../utils/countries';
import Avatar from '../components/Avatar';

export default function RegisterPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [country, setCountry] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [photo, setPhoto] = useState(null);
  const [photoUrl, setPhotoUrl] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTo = searchParams.get('redirect');
  const { showToast } = useToast();
  // Set when the account exists but the verification email could not be sent.
  // The person is then offered a reset email for the address they just proved
  // they can use, so a mail-delivery outage can never lock them out of a new
  // account.
  const [deliveryFailed, setDeliveryFailed] = useState(false);
  const resetEmail = usePasswordReset();

  const handlePhotoChange = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      setError('Please choose an image file for your profile photo.');
      return;
    }
    try {
      const result = await uploadImageToCloudinary(file);
      setPhotoUrl(result.secureUrl);
      setPhoto(file);
    } catch (err) {
      setError(err.message || 'Photo upload failed. Please try again.');
    }
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setError('');

    if (!country.trim()) {
      setError('Please select your country.');
      return;
    }
    if (password.length < 6) {
      setError('Your password must be at least 6 characters long.');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    let accountCreated = false;
    try {
      // 1. Create the Firebase Auth account.
      const cred = await createUser(email.trim(), password);
      const uid = cred.user.uid;

      // 2. Create the Firestore user document (role defaults to "user" — a
      //    normal user can never choose their own role).
      await ensureUserDocument(uid, {
        email: email.trim(),
        name,
        photoURL: photoUrl,
        country,
        phone: phone.trim(),
      });

      // 3. Sync display name / photo onto the Auth profile.
      await syncProfile({ displayName: name, photoURL: photoUrl || null }).catch(() => {});

      // 4. Send the six-digit verification code. The server generates it and
      // Brevo delivers it — no Firebase verification link is used. Account
      // creation has already succeeded, so a delivery failure must not pretend
      // registration failed, and must not strand the new account on a screen
      // that asks for a code which never arrived either. `accountCreated`
      // marks everything from here on so the catch block can tell "the account
      // was not created" from "the account exists, the email did not go out".
      let verificationSent = true;
      accountCreated = true;
      try {
        await requestVerificationOtp();
      } catch {
        verificationSent = false;
      }

      if (!verificationSent) {
        // The account exists and is signed in, but no email could be sent.
        // Go straight to the reset-email offer: it names the problem and gives
        // a route back in, instead of looping on a verification screen whose
        // own resend would fail for the same reason.
        showToast('Account created, but we could not send the verification email.', 'info');
        setDeliveryFailed(true);
        return;
      }

      showToast('Account created. Check your email for a six-digit verification code.', 'success');
      const verifyParams = new URLSearchParams();
      if (redirectTo?.startsWith('/') && !redirectTo.startsWith('//')) {
        verifyParams.set('redirect', redirectTo);
      }
      const query = verifyParams.toString();
      navigate(query ? `/verify-email?${query}` : '/verify-email');
    } catch (err) {
      if (accountCreated) {
        // The account is signed in and its profile was written; only a later
        // step failed (normally the verification email). Say so on the
        // "account is ready" screen with its own retry options instead of
        // showing an error on a registration form that has already succeeded.
        showToast('Account created, but we could not send the verification email.', 'info');
        setDeliveryFailed(true);
      } else {
        setError(friendlyAuthError(err));
      }
    } finally {
      setLoading(false);
    }
  };

  const resendVerificationCode = async () => {
    if (loading) return;
    setLoading(true);
    try {
      await requestVerificationOtp();
      showToast('We have sent a new six-digit code to your email.', 'success');
      navigate('/verify-email');
    } catch (err) {
      showToast(err?.message || 'The code still could not be sent.', 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleContinue = () => navigate(redirectTo?.startsWith('/') && !redirectTo.startsWith('//') ? redirectTo : '/');

  const handleLeave = async () => {
    await logout().catch(() => {});
    navigate('/login', { replace: true });
  };

  if (deliveryFailed) {
    return (
      <div className="auth-card">
        <h1 className="auth-card__title">Your account is ready</h1>
        <p className="auth-card__subtitle">
          We created your Seedwel Hub account, but the verification email could not be sent to{' '}
          <strong className="reset-address">{email.trim().toLowerCase()}</strong>. Nothing is lost — choose how to
          continue.
        </p>

        {resetEmail.sent && (
          <ResetSentNotice email={resetEmail.state.email} message={resetEmail.state.message} className="mb-16" />
        )}
        {resetEmail.error && (
          <div className="mb-16">
            <ResetErrorNotice
              info={resetEmail.error}
              sending={resetEmail.sending}
              onRetry={isRetryableResetFailure(resetEmail.error) ? () => resetEmail.send(email) : undefined}
            />
          </div>
        )}

        <button type="button" className="btn btn--primary btn--block" onClick={handleContinue}>
          Continue to Seedwel Hub
        </button>
        <p className="form__hint">
          You can verify your address later from Settings → Account. Until then you keep full access.
        </p>
        <p className="form__hint">
          Need the reset email another time? It is always available under Settings → Password.
        </p>

        <div className="reset-actions mt-16">
          <button
            type="button"
            className="btn btn--outline btn--block"
            onClick={resendVerificationCode}
            disabled={loading}
          >
            {loading ? 'Sending…' : 'Try the verification code again'}
          </button>
          <button
            type="button"
            className="btn btn--outline btn--block"
            onClick={() => resetEmail.send(email)}
            disabled={resetEmail.sending}
          >
            {resetEmail.sending ? 'Sending…' : 'Send a password reset email instead'}
          </button>
        </div>
        <p className="form__hint">
          The reset email confirms that this address reaches you. If neither email arrives, the address may be
          misspelled — go back and register with the correct one.
        </p>

        <div className="auth-card__alt">
          <button type="button" className="btn btn--ghost btn--sm" onClick={handleLeave}>
            Use a different email address
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-card">
      <h1 className="auth-card__title">Create your account</h1>
      <p className="auth-card__subtitle">Join Seedwel Hub to buy, sell, manage and grow.</p>

      {error && <div className="form__msg form__msg--error" role="alert">{error}</div>}

      <form className="form" onSubmit={handleSubmit}>
        <div className="form__group">
          <label className="form__label">Profile photo (optional)</label>
          <div className="flex items-center gap-16">
            <Avatar src={photoUrl} name={name} size="lg" />
            <label className="btn btn--secondary btn--sm">
              Choose photo
              <input type="file" accept="image/*" style={{ display: 'none' }} onChange={handlePhotoChange} />
            </label>
          </div>
        </div>

        <div className="form__group">
          <label className="form__label" htmlFor="reg-name">Full name</label>
          <input
            id="reg-name"
            type="text"
            className="form__input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your full name"
            required
            autoComplete="name"
          />
        </div>
        <div className="form__group">
          <label className="form__label" htmlFor="reg-email">Email</label>
          <input
            id="reg-email"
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
          <label className="form__label" htmlFor="reg-country">Country</label>
          <select
            id="reg-country"
            className="form__input form__select"
            value={country}
            onChange={(e) => setCountry(e.target.value)}
            required
            autoComplete="country-name"
          >
            {COUNTRY_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </div>
        <div className="form__group">
          <label className="form__label" htmlFor="reg-phone">Phone (optional)</label>
          <input
            id="reg-phone"
            type="tel"
            className="form__input"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+256 700 000 000"
            autoComplete="tel"
          />
        </div>
        <div className="form__row">
          <div className="form__group">
            <label className="form__label" htmlFor="reg-password">Password</label>
            <input
              id="reg-password"
              type="password"
              className="form__input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Min 6 characters"
              required
              autoComplete="new-password"
            />
          </div>
          <div className="form__group">
            <label className="form__label" htmlFor="reg-confirm">Confirm password</label>
            <input
              id="reg-confirm"
              type="password"
              className="form__input"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              placeholder="Repeat password"
              required
              autoComplete="new-password"
            />
          </div>
        </div>

        <button type="submit" className="btn btn--primary btn--block" disabled={loading}>
          {loading ? 'Creating account…' : 'Create Account'}
        </button>
      </form>

      <div className="auth-card__alt">
        Already have an account? <Link to={redirectTo ? `/login?redirect=${encodeURIComponent(redirectTo)}` : '/login'}>Log in</Link>
      </div>
    </div>
  );
}
