import { useEffect, useRef } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext';
import { hasFinishedReset, isPasswordResetCompletion, publicScreenRedirect, withoutResetCompletion } from '../../utils/passwordReset';

// The screens that are only for visitors who are signed out (log in, register,
// forgot password), as the router draws them: inside the auth layout, behind
// this guard. It lives in a file of its own, away from the list of every
// screen of the app in src/App.jsx, so that the guard a visitor meets on the
// way to the log-in screen can be run, and pressed, in the checks.
// The layout these screens are drawn in is the app's own, unchanged.
export { default as AuthLayout } from '../../layouts/AuthLayout';

export function PublicOnly({ children }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  // The device has been sent home from this screen already, and the session
  // that did it is still there (see below).
  const sentHome = useRef(false);
  useEffect(() => {
    if (!user) sentHome.current = false;
  }, [user]);
  if (loading) return <div className="page" role="status" aria-busy="true"><p>Loading…</p></div>;
  // A finished password reset is announced on the login screen, in the page
  // the password was saved in (see LoginPage). Someone who still has a session
  // on this device — a different account, whose password has not changed —
  // must be able to read that confirmation, so the login screen is reachable
  // while signed in instead of bouncing home (see publicScreenRedirect: that
  // is the only case, and it is the same rule the log-in screen follows).
  //
  // An address in the old shape of the confirmation (?passwordReset=complete)
  // does not keep a signed-in device here — a link must not decide that. But
  // the old word is cleaned off the address first, and only then is the
  // device sent home: what the address bar still says after the sending home
  // is "/" and nothing about a reset.
  if (user && !hasFinishedReset() && isPasswordResetCompletion(location.search)) {
    return <Navigate to={{ pathname: location.pathname, search: withoutResetCompletion(location.search) }} replace />;
  }
  // Redirects logged-in users away from auth pages — once. `<Navigate>` writes
  // the new address into the address bar and only then tells the router, and
  // the screen it replaces is drawn once more in between. A guard that sent a
  // signed-in visitor home every time it was drawn would therefore send them
  // home again on every one of those in-between drawings, for ever: a browser
  // tab spins, and no screen is ever reached. The sending home is remembered
  // here instead, and done once for as long as the session lasts.
  const home = publicScreenRedirect(Boolean(user));
  if (home && !sentHome.current) {
    sentHome.current = true;
    return <Navigate to={home} replace />;
  }
  return children;
}
