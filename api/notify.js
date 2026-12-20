// POST /api/notify
//
// The only way one account may notify another. Firestore rules restrict
// client-side notification creates to self-addressed ones; every cross-user
// notification ("new order", "payment confirmed", "new message", …) is created
// here after:
//
//   • the caller's ID token is verified,
//   • the payload is sanitised (utils/notifyPolicy),
//   • the caller's relationship with the recipient is verified
//     (conversation / group / order / ticket / review — see notifyService),
//   • the caller is under the hourly rate limit.
//
// The endpoint then hands the event to the push/email dispatcher when one is
// configured (Stage 3 — server/eventEmail.js + FCM).

import { getAdminAuth, getAdminDb, isAdminConfigured } from '../server/firebaseAdmin.js';
import { resolveCorsOrigin } from '../server/settings.js';
import { sendJson, verifyCaller, readJsonBody, applyCors } from '../server/apiUtils.js';
import { createTrustedNotification, NotifyError } from '../server/notifyService.js';

export default async function handler(request, response) {
  applyCors(request, response, resolveCorsOrigin);
  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {});
    return;
  }
  if (request.method !== 'POST') {
    sendJson(response, 405, { ok: false, error: 'method-not-allowed' });
    return;
  }
  if (!isAdminConfigured()) {
    sendJson(response, 501, { ok: false, configured: false });
    return;
  }

  const caller = await verifyCaller(request, getAdminAuth);
  if (!caller) {
    sendJson(response, 401, { ok: false, error: 'unauthenticated' });
    return;
  }

  try {
    const body = await readJsonBody(request);
    const adminDb = getAdminDb();

    let dispatch = null;
    try {
      const emailModule = await import('../server/eventEmail.js');
      if (typeof emailModule.createEventDispatcher === 'function') {
        dispatch = emailModule.createEventDispatcher(adminDb);
      }
    } catch {
      /* dispatcher stage absent — in-app notification only */
    }

    const notification = await createTrustedNotification({
      adminDb,
      callerUid: caller.uid,
      payload: {
        recipientId: body.recipientId,
        title: body.title,
        message: body.message,
        type: body.type,
        related: body.related || {},
      },
      dispatch,
    });
    sendJson(response, 201, { ok: true, notification });
  } catch (error) {
    if (error instanceof NotifyError) {
      const status =
        error.code === 'rate-limited' ? 429 : error.code === 'forbidden' ? 403 : 400;
      sendJson(response, status, { ok: false, error: error.code, message: error.message });
      return;
    }
    console.error('[notify] unexpected failure:', error?.code || error?.name || 'unknown');
    sendJson(response, 500, { ok: false, error: 'server-error' });
  }
}
