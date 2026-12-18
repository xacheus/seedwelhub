// Fire-and-forget request for the optional Brevo quotation/order emails.
//
// The endpoint re-reads the document, the recipient and their preferences, so a
// failure here means "no email" and nothing else. Nothing here may throw.

import { Capacitor } from '@capacitor/core';
import { getCurrentUser } from './auth';
import { APP_ORIGIN } from '../utils/constants';

function notifyEndpoint() {
  const override = import.meta.env.VITE_ACTIVITY_NOTIFY_URL;
  if (override) return override;
  return Capacitor.isNativePlatform()
    ? `${APP_ORIGIN}/api/notify-activity`
    : '/api/notify-activity';
}

export async function requestActivityEmailNotification({ kind, id, event }) {
  if (!kind || !id || !event) return false;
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
      body: JSON.stringify({ kind, id, event }),
      keepalive: true,
    });
    return response.ok;
  } catch {
    return false;
  }
}
