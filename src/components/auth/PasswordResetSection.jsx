// Settings → Password.
//
// The signed-in person asks for a reset link here. Everything that can stop
// that email from arriving is answered on this screen instead of in a toast
// that disappears after four seconds:
//
//   * the exact address the mail goes to;
//   * an account with no password (signed up with Google, for example) — there
//     is nothing to reset, and saying "sent" would be a lie;
//   * an address that has not been verified yet, which is the most common
//     reason a reset mail is slow to appear or lands in spam;
//   * every failure, in plain words, with a retry that works.

import { useSearchParams } from 'react-router-dom';
import Button from '../Button';
import Icon from '../Icon';
import usePasswordReset from '../../hooks/usePasswordReset';
import { hasPasswordCredential, linkedProviderLabel } from '../../firebase/auth';
import { isRetryableResetFailure } from '../../utils/passwordReset';
import { ResetErrorNotice, ResetSentNotice } from './PasswordResetNotice';

export default function PasswordResetSection({ user, email, onSent }) {
  const [searchParams] = useSearchParams();
  const showCode = import.meta.env.DEV || searchParams.get('authDebug') === '1';
  const reset = usePasswordReset({ onSent });

  const address = String(email || '').trim();
  const provider = linkedProviderLabel(user);
  const canReset = hasPasswordCredential(user) && Boolean(address);
  const verified = Boolean(user?.emailVerified);

  const handleSend = () => reset.send(address);
  // Second route offered only where Firebase has told us the optional return
  // URL was the problem — or on a failure we could not classify at all.
  const handleFallback = () => reset.send(address, { skipContinueUrl: true });
  const canRetry = isRetryableResetFailure(reset.error);
  const offerFallback = canRetry && reset.error.kindOfFailure !== 'rate-limit';

  return (
    <div className="panel" aria-busy={reset.sending}>
      <h2 className="panel__title">Password</h2>

      {!canReset ? (
        <>
          <p className="text-muted">
            {provider
              ? `This account signs in with ${provider}, so there is no Seedwel Hub password to reset. Use “Continue with ${provider}” on the log-in screen.`
              : 'This account has no email address, so a reset email cannot be sent. Add an email address in the Account tab, then try again.'}
          </p>
          <p className="form__msg form__msg--info mt-16">
            <Icon name="info" size={15} strokeWidth={2.2} /> Your sign-in is managed elsewhere — your password there stays unchanged.
          </p>
        </>
      ) : (
        <>
          <p className="text-muted">
            We&apos;ll email a secure reset link to <strong className="reset-address">{address}</strong>.
          </p>
          <p className="text-muted mt-8">For your safety the link works once and expires after a short time.</p>

          {!verified && (
            <p className="form__msg form__msg--info mt-16">
              <Icon name="info" size={15} strokeWidth={2.2} /> This email address is not verified yet. The reset link
              still works, but account emails are more likely to land in spam until it is verified. Verify your address
              from the Account tab for reliable delivery.
            </p>
          )}

          {reset.sent && (
            <ResetSentNotice email={reset.state.email} message={reset.state.message} className="mt-16" />
          )}
          {reset.error && (
            <div className="mt-16">
              <ResetErrorNotice
                info={reset.error}
                showCode={showCode}
                sending={reset.sending}
                onRetry={canRetry ? handleSend : undefined}
                showFallback={offerFallback && !reset.state.skipContinueUrl}
                onFallback={handleFallback}
              />
            </div>
          )}

          <div className="reset-actions mt-16">
            <Button
              variant="primary"
              loading={reset.sending}
              disabled={reset.sending || reset.cooldown > 0}
              onClick={handleSend}
            >
              {reset.sending
                ? 'Sending…'
                : reset.cooldown > 0
                  ? `Resend available in ${reset.cooldown}s`
                  : reset.sent || reset.error
                    ? 'Send Password Reset Email again'
                    : 'Send Password Reset Email'}
            </Button>
            {reset.error?.kindOfFailure === 'invalid-address' && (
              <p className="form__hint">
                The address on this account does not look valid. Correct it in the Account tab, then come back here.
              </p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
