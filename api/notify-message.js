// POST /api/notify-message
//
// Optional Brevo email for a marketplace message, called by the client right
// after a send. In-app notifications (and push) stay the primary channel; this
// is only the fallback for a recipient who is not in the app.
//
// The client is never trusted: the conversation, the recipient, the preview and
// the recipient's preferences are all re-read server-side, and the send decision
// comes from `shouldSendMessageEmail` (pure, unit-tested).

import { getAdminAuth, getAdminDb, isAdminConfigured } from '../server/firebaseAdmin.js';
import { EmailDeliveryError, brevoConfigFromEnv, isBrevoConfigured, sendTransactionalEmail } from '../server/brevo.js';
import { buildMessageEmail, shouldSendMessageEmail } from '../server/messageEmail.js';
import { resolveCorsOrigin } from '../server/settings.js';

const STATE_COLLECTION = 'messageEmailState';

function sendJson(response, status, body) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(body));
}

function readBearerToken(request) {
  const header = request.headers?.authorization || request.headers?.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(String(header));
  return match ? match[1].trim() : '';
}

function millis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  if (typeof value === 'number') return value;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

async function readBody(request) {
  const body = request.body;
  if (!body) return {};
  if (typeof body === 'object') return body;
  try {
    return JSON.parse(body);
  } catch {
    return {};
  }
}

export default async function handler(request, response) {
  const allowedOrigin = resolveCorsOrigin(request.headers?.origin);
  if (allowedOrigin) {
    response.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  }

  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {});
    return;
  }
  if (request.method !== 'POST') {
    sendJson(response, 405, { sent: false, error: 'method-not-allowed' });
    return;
  }

  if (!isAdminConfigured() || !isBrevoConfigured(brevoConfigFromEnv())) {
    // No credentials: in-app notifications are the whole story. The client
    // ignores this silently.
    sendJson(response, 501, { sent: false, configured: false });
    return;
  }

  const token = readBearerToken(request);
  if (!token) {
    sendJson(response, 401, { sent: false, error: 'unauthenticated' });
    return;
  }

  let caller;
  try {
    caller = await getAdminAuth().verifyIdToken(token, true);
  } catch {
    sendJson(response, 401, { sent: false, error: 'unauthenticated' });
    return;
  }

  const body = await readBody(request);
  const conversationId = typeof body.conversationId === 'string' ? body.conversationId.trim() : '';
  if (!conversationId || conversationId.length > 200) {
    sendJson(response, 400, { sent: false, error: 'invalid-conversation' });
    return;
  }

  try {
    const db = getAdminDb();
    const conversationSnap = await db.collection('conversations').doc(conversationId).get();
    if (!conversationSnap.exists) {
      // Same answer for "missing" and "not yours" so conversation ids cannot be
      // probed from the API.
      sendJson(response, 404, { sent: false, error: 'not-found' });
      return;
    }
    const conversation = conversationSnap.data() || {};
    const participants = conversation.participantIds || conversation.participants || [];
    if (!participants.includes(caller.uid)) {
      sendJson(response, 404, { sent: false, error: 'not-found' });
      return;
    }
    if (participants.length !== 2) {
      sendJson(response, 400, { sent: false, error: 'not-direct' });
      return;
    }

    const recipientId = participants.find((uid) => uid !== caller.uid);
    const stateRef = db.collection(STATE_COLLECTION).doc(`${conversationId}__${recipientId}`);
    const [stateSnap, recipientSnap] = await Promise.all([
      stateRef.get(),
      db.collection('users').doc(recipientId).get(),
    ]);
    const state = stateSnap.exists ? stateSnap.data() || {} : {};
    const recipient = recipientSnap.exists ? recipientSnap.data() || {} : {};

    const now = Date.now();
    const decision = shouldSendMessageEmail({
      conversation,
      recipientId,
      preferences: recipient.notificationPrefs || {},
      lastSentAt: millis(state.lastSentAt),
      now,
    });

    if (!decision.send) {
      // Keep a bounded backlog so a batched summary can say "3 new messages".
      const pending = Math.min(99, (Number(state.pendingCount) || 0) + 1);
      await stateRef.set({ pendingCount: pending, updatedAt: new Date() }, { merge: true }).catch(() => {});
      sendJson(response, 200, { sent: false, reason: decision.reason });
      return;
    }

    let recipientEmail = recipient.email || '';
    let recipientName = recipient.name || '';
    if (!recipientEmail) {
      const account = await getAdminAuth().getUser(recipientId).catch(() => null);
      recipientEmail = account?.email || '';
      recipientName = recipientName || account?.displayName || '';
    }
    if (!recipientEmail) {
      sendJson(response, 200, { sent: false, reason: 'no-email' });
      return;
    }

    const senderSnap = await db.collection('users').doc(caller.uid).get().catch(() => null);
    const senderName =
      (senderSnap?.exists && senderSnap.data()?.name) ||
      caller.name ||
      conversation[`displayName_${caller.uid}`] ||
      'Someone';

    const mail = buildMessageEmail({
      recipientName,
      senderName,
      preview: String(conversation.lastMessage || '').slice(0, 240),
      count: (Number(state.pendingCount) || 0) + 1,
      conversationId,
      productName: conversation.context?.name || '',
    });

    await sendTransactionalEmail({
      config: brevoConfigFromEnv(),
      to: recipientEmail,
      subject: mail.subject,
      htmlContent: mail.htmlContent,
      textContent: mail.textContent,
    });

    await stateRef
      .set({ lastSentAt: new Date(now), pendingCount: 0, updatedAt: new Date(now) }, { merge: true })
      .catch(() => {});

    sendJson(response, 200, { sent: true, via: 'brevo' });
  } catch (error) {
    if (error instanceof EmailDeliveryError) {
      if (error.code === 'not-configured') {
        sendJson(response, 501, { sent: false, configured: false });
        return;
      }
      console.error(`[notify-message] Brevo delivery failed (${error.code}, HTTP ${error.status || '-'})`);
      sendJson(response, 502, { sent: false, error: 'delivery-failed' });
      return;
    }
    console.error('[notify-message] unexpected failure:', error?.code || error?.name || 'unknown');
    sendJson(response, 500, { sent: false, error: 'server-error' });
  }
}
