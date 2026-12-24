import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import usePasswordReset, { linkedPasswordProvider } from '../hooks/usePasswordReset';
import { federatedProviderForEmail } from '../firebase/auth';
import { ResetErrorNotice, ResetSentNotice } from '../components/auth/PasswordResetNotice';
import { isRetryableResetFailure, typedAddressOf } from '../utils/passwordReset';

// "Forgot password?" — the signed-out half of the password-reset flow.
//
// This screen used to show whatever `friendlyAuthError()` returned, and when
// Firebase refused the request because of the host the page was served from,
// that was a dead end: the person could not tell whether their address was
// wrong, whether the mail was on its way, or whether the site was broken.
// It now names the destination, says what happened, and always offers a way
// forward that works on any device.

/** The same address, however it was typed (spaces, capitals). */
function isSameAddress(typed, address) {
  return String(typed ?? '').trim().toLowerCase() === String(address ?? '').trim().toLowerCase();
}

export default function ForgotPasswordPage() {
  const [searchParams] = useSearchParams();
  // The address of this screen can name the address a reset link was asked for
  // (`/forgot-password?email=…`) — the reset screen does when it sends someone
  // back here after refusing their link. It only ever fills the field in, so
  // the address does not have to be typed again: nothing is sent by itself, and
  // no email goes to an address that was not typed or confirmed here.
  const [email, setEmail] = useState(() => typedAddressOf(searchParams.toString()));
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

  const handleSubmit = async (event) => {
    event.preventDefault();
    setProviderNote(null);
    // `quiet`: this screen confirms every request in the same words, whether
    // or not an account exists, so a failure is shown here rather than also
    // announced in the console.
    const result = await reset.send(email, { user: null, quiet: true });
    if (!result.sent) return;
    // Nobody is signed in here, so a Google-only account cannot be detected
    // from a provider list. Ask Firebase which sign-in methods the address has;
    // if it is linked to a social provider and has no password, say so instead
    // of letting the person wait for an email that will never be useful. The
    // question is optional — the email has gone out already — and its answer
    // is kept with the address it was asked about, so a slow answer for one
    // address can never be shown while another address is on the screen.
    const address = result.result.email;
    const note = await linkedPasswordProvider(address, federatedProviderForEmail);
    if (note) setProviderNote(note);
  };

  // The note is about one address. It is shown only while that address is the
  // one that was just sent to and is still in the field.
  const note =
    providerNote && reset.sent && providerNote.email === reset.state.email && isSameAddress(email, providerNote.email)
      ? providerNote
      : null;

  // Anything that depends on the optional return URL gets a second route that
  // does without it, so a refused URL can never be the end of the road.
  const canRetry = isRetryableResetFailure(reset.error);
  const showFallback =
    canRetry && !reset.state.skipContinueUrl && reset.error.kindOfFailure !== 'rate-limit';

  const handleFallback = () => reset.send(email, { skipContinueUrl: true, user: null, quiet: true });

  return (
    <div className="auth-card">
      <h1 className="auth-card__title">Reset your password</h1>
      <p className="auth-card__subtitle">
        Enter the email address linked to your account. We&apos;ll send it a link for choosing a new password.
      </p>

      {reset.sent && !note && (
        <ResetSentNotice email={reset.state.email} message={reset.state.message} className="mb-16" />
      )}
      {note && (
        <div className="form__msg form__msg--info mb-16" role="status">
          <strong>This account signs in with {note.provider}.</strong> It has no Seedwel Hub password, so
          there is nothing to reset — use “Continue with {note.provider}” on the log-in screen. If you were
          sent a reset link just now, you can ignore it.
        </div>
      )}
      {reset.error && (
        <div className="mb-16">
          <ResetErrorNotice
            info={reset.error}
            showCode={showCode}
            sending={reset.sending}
            onRetry={canRetry ? () => reset.send(reset.state.email || email, { user: null, quiet: true }) : undefined}
            showFallback={showFallback}
            onFallback={handleFallback}
          />
        </div>
      )}

      <form className="form" onSubmit={handleSubmit} noValidate>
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
