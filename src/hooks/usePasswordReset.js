// One password-reset request, with every state a screen has to show.
//
// Shared by every screen that offers a reset email — Settings → Password, the
// forgot-password screen and the "your account is ready" offer after
// registration — so they behave identically on every device:
//
//   * the request itself is built from the email address alone
//     (`src/utils/passwordReset.js` + `passwordResetTransport.js`);
//   * a double tap, or a second tap inside the wait after a send, sends
//     nothing; a retry after a failure is never held back by that wait;
//   * success and failure are both returned as structured state, never as a
//     bare string, so a screen cannot accidentally drop the reason;
//   * a failed request can be retried immediately, and the retry reports the
//     second outcome rather than the first;
//   * the signed-in account is recognised, so an account that has no password
//     (it signs in with Google, for example) is told so instead of being
//     promised an email that could never arrive.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  sendPasswordReset,
  passwordResetErrorInfo,
  authDiagnostics,
  getCurrentUser,
  hasPasswordCredential,
  linkedProviderLabel,
} from '../firebase/auth';
import {
  RESET_COOLDOWN_SECONDS,
  describePasswordResetError,
  isPlausibleEmail,
  passwordResetSentMessage,
  resetFailureInfo,
} from '../utils/passwordReset';
import { noPasswordError } from '../utils/passwordResetTransport';

const IDLE = Object.freeze({ status: 'idle' });
const NO_PASSWORD_CODE = 'auth/no-password-credential';

/**
 * Look at who an address signs in with, when the screen wants to know.
 *
 * `ask` is `federatedProviderForEmail`. It answers '' for an address with a
 * password (or one that is not registered at all — the two are deliberately
 * indistinguishable) and the provider's name for an account that signs in
 * through it and has no password. The question is optional: it is asked only
 * after the email has gone, it never throws, and whatever it answers about one
 * address is never reported for another.
 *
 * @param {string} address the address the email was just sent to
 * @param {Function} ask
 * @returns {Promise<{ provider: string, email: string }|null>}
 */
export async function linkedPasswordProvider(address, ask) {
  const email = String(address ?? '').trim();
  if (typeof ask !== 'function' || !email) return null;
  try {
    const provider = await ask(email);
    return provider ? { provider: String(provider), email } : null;
  } catch {
    // The email was sent; nothing about this question can turn that into a
    // failure.
    return null;
  }
}

export default function usePasswordReset({ onSent } = {}) {
  const [state, setState] = useState(IDLE);
  const [cooldown, setCooldown] = useState(0);
  // The address the person last pressed Send for. When a failed request is
  // retried, the new attempt must be reported even if it fails in exactly the
  // same way — so a retry always costs exactly one request.
  const lastAttempt = useRef('');
  const inFlight = useRef(false);
  const alive = useRef(true);
  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;
  // The latest status, readable inside `send` without re-creating it on every
  // render (a stale closure here is what once made a retry cost two requests).
  const stateRef = useRef('idle');
  stateRef.current = state.status;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  // The wait that follows a send, counted in seconds on this device. It is read
  // from a ref inside `send`, so the function never has to be re-created when
  // the count changes — and a screen that captured `send` earlier still knows
  // whether it is time to send again.
  const cooldownRef = useRef(0);
  const startCooldown = useCallback((seconds) => {
    const value = Math.max(0, Number(seconds) || 0);
    cooldownRef.current = value;
    setCooldown(value);
  }, []);
  // Device-local wait after a successful send, so an impatient tap cannot spend
  // the per-address limit Firebase enforces. Nothing is ever blocked by it for
  // a person who asked to try again: the main button says how long to wait,
  // and a retry after a failure goes out at once.
  useEffect(() => {
    if (cooldown <= 0) return undefined;
    const timer = setTimeout(() => {
      const next = Math.max(0, cooldownRef.current - 1);
      cooldownRef.current = next;
      setCooldown(next);
    }, 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  // Forget the last result: used when the person edits the address (a new
  // address is a new question), and when a screen leaves its "sent" state. The
  // wait after a send is about the address that was sent to, so it goes too.
  const reset = useCallback(() => {
    lastAttempt.current = '';
    setState(IDLE);
    startCooldown(0);
  }, [startCooldown]);

  /**
   * @param {string} email
   * @param {{ skipContinueUrl?: boolean, user?: object|null, quiet?: boolean }} [options]
   * @returns {Promise<{ sent: boolean, info?: object }>}
   */
  const send = useCallback(
    async (email, options = {}) => {
      const address = String(email ?? '').trim().toLowerCase();
      if (inFlight.current) return { sent: false, busy: true };

      if (!isPlausibleEmail(address)) {
        // Caught on the device before any network round-trip. The wording is
        // the same one the pure module uses for Firebase's own answer.
        const invalid = Object.assign(new Error('A valid email address is required.'), {
          code: address ? 'auth/invalid-email' : 'auth/missing-email',
        });
        const info = describePasswordResetError(invalid);
        lastAttempt.current = address;
        setState({ status: 'error', info, email: address });
        return { sent: false, info };
      }
      const isRetry = address === lastAttempt.current && stateRef.current === 'error';
      // `quiet` is for callers that ask "may I say it was sent?" rather than
      // "send one": they get the same request, but a failure is not announced
      // in the console because the screen already knows and has a better line.
      const quiet = Boolean(options.quiet);
      // The wait after a send applies to new requests. An explicit retry of a
      // failed one always goes out — Firebase's own answer is the authority on
      // whether it is too soon, not a clock on this device that may be wrong.
      if (cooldownRef.current > 0 && !isRetry) return { sent: false, coolingDown: true };
      lastAttempt.current = address;

      inFlight.current = true;
      // Reset first, so the next result — success or the very same failure —
      // is always a new object and the screen always re-renders.
      setState({ status: 'sending', email: address, skipContinueUrl: Boolean(options.skipContinueUrl) });
      try {
        // When the signed-in account is the address being asked about, an
        // account with no password is told so instead of being promised an email.
        const account = options.user === undefined ? getCurrentUser() : options.user;
        const belongsToAccount = Boolean(account?.email) && String(account.email).trim().toLowerCase() === address;
        const isPasswordAccount = hasPasswordCredential(account);
        if (belongsToAccount && !isPasswordAccount) {
          // Nothing was asked of Firebase, so this is not logged as a failure:
          // it is the truthful answer to a question the screen can raise.
          throw noPasswordError(linkedProviderLabel(account));
        }
        const result = await sendPasswordReset(address, { ...options, user: null, quiet });
        const sent = {
          status: 'sent',
          email: address,
          retried: Boolean(result?.retried),
          local: Boolean(result?.local),
          message: passwordResetSentMessage(result?.email || address),
        };
        if (alive.current) {
          setState(sent);
          startCooldown(RESET_COOLDOWN_SECONDS);
        }
        try {
          onSentRef.current?.(sent);
        } catch {
          /* a notification must never turn a sent email into a failure */
        }
        return { sent: true, result: sent };
      } catch (error) {
        // Every failure is described. `quiet` callers — and the "this account
        // has no password" answer, which never reached Firebase — are described
        // without the console line, because nothing failed on the wire.
        const info =
          quiet || error?.code === NO_PASSWORD_CODE
            ? error?.passwordReset?.message
              ? error.passwordReset
              : describePasswordResetError(error, authDiagnostics())
            : error?.passwordReset?.message
              ? error.passwordReset
              : passwordResetErrorInfo(error) || resetFailureInfo(error, authDiagnostics());
        if (alive.current) {
          setState({
            status: 'error',
            info,
            email: address,
            // The account question (has it got a password?) is answered before
            // anything is sent; it is not a failed attempt with a return URL.
            skipContinueUrl: Boolean(options.skipContinueUrl) || info.code === NO_PASSWORD_CODE,
          });
          // A "sent" answer starts the wait. A rate-limit answer does not: its
          // own "Try again" must work at once, and if it really is too soon
          // Firebase says so again in plain words.
        }
        return { sent: false, info };
      } finally {
        inFlight.current = false;
      }
    },
    [startCooldown]
  );

  return {
    state,
    cooldown,
    sending: state.status === 'sending',
    sent: state.status === 'sent',
    error: state.status === 'error' ? state.info : null,
    send,
    reset,
  };
}
