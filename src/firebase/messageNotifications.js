// Fire-and-forget request for the optional Brevo "new message" email.
//
// The endpoint re-reads everything server-side and throttles per conversation,
// so the worst case for a failure here is simply "no email" — in-app
// notifications and push are unaffected. Nothing here may throw.

import { Capacitor } from '@capacitor/core';
import { getCurrentUser } from './auth';
import { APP_ORIGIN } from '../utils/constants';

function notifyEndpoint() {
  const override = import.meta.env.VITE_MESSAGE_NOTIFY_URL;
  if (override) return override;
  // Inside the Android WebView a relative path would hit https://localhost.
  return Capacitor.isNativePlatform()
    ? `${APP_ORIGIN}/api/notify-message`
    : '/api/notify-message';
}

export async function requestMessageEmailNotification(conversationId) {
  if (!conversationId) return false;
  const user = getCurrentUser();
  if (!user) return false;

  let token;
  try {
    token = await user.getIdToken();
  } catch {
    return false;
  }
  if (!token) return false;

  try {
    const response = await fetch(notifyEndpoint(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ conversationId }),
      keepalive: true,
    });
    return response.ok;
  } catch {
    return false;
  }
}
