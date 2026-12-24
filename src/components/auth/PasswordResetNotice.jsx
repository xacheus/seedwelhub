// The result of a password-reset request, rendered in full.
//
// A reset email either went out or it did not, and a person standing in front
// of the old "Could not send reset email." had no idea which. These two
// components are the only way any reset screen reports an outcome: the
// success names the destination and says where else to look, and the failure
// always states the reason in plain words plus the one thing to do next. The
// raw Firebase code is shown only in development or with ?authDebug=1 — on a
// phone that switch is the only way to get the code off the device.

import Icon from '../Icon';
import { PASSWORD_RESET_SPAM_HINT } from '../../utils/passwordReset';

export function ResetSentNotice({ email, message, className = '' }) {
  return (
    <div className={`form__msg form__msg--success reset-result ${className}`.trim()} role="status">
      <span className="reset-result__icon" aria-hidden="true"><Icon name="circleCheck" size={18} strokeWidth={2.2} /></span>
      <div>
        <p className="reset-result__title">{message}</p>
        <p className="reset-result__text">{PASSWORD_RESET_SPAM_HINT}</p>
      </div>
    </div>
  );
}

/**
 * @param {object} props
 * @param {object} props.info        result of describePasswordResetError
 * @param {boolean} [props.showCode] render the raw code (dev / ?authDebug=1)
 * @param {Function} [props.onRetry]
 * @param {boolean} [props.sending] a request is in flight; both buttons wait
 * @param {Function} [props.onFallback] second attempt that skips the return URL
 * @param {boolean} [props.showFallback]
 */
export function ResetErrorNotice({
  info,
  showCode = false,
  onRetry,
  sending = false,
  onFallback,
  showFallback = false,
}) {
  if (!info) return null;
  return (
    <div className="form__msg form__msg--error reset-result" role="alert">
      <span className="reset-result__icon" aria-hidden="true"><Icon name="alert" size={18} strokeWidth={2.2} /></span>
      <div>
        <p className="reset-result__title">{info.message}</p>
        {info.detail && <p className="reset-result__text">{info.detail}</p>}
        {showCode && info.code && <p className="form__msg__detail">Error code: {info.code}</p>}
        {(onRetry || (showFallback && onFallback)) && (
          <div className="reset-result__actions">
            {onRetry && (
              <button type="button" className="btn btn--outline btn--sm" onClick={onRetry} disabled={sending}>
                {sending ? 'Sending…' : 'Try again'}
              </button>
            )}
            {showFallback && onFallback && (
              <button type="button" className="btn btn--ghost btn--sm" onClick={onFallback} disabled={sending}>
                Send without returning to this page
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
