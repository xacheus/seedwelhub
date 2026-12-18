// POST /api/notify-activity
//
// Optional Brevo email for a quotation or order event (quotation sent /
// accepted / declined, order placed / status changed / payment changed).
//
// Same rules as /api/notify-message: the client is never trusted. The caller is
// identified from the ID token, the document is re-read with the Admin SDK, the
// recipient is derived from the document itself, their preferences are honoured,
// and one event emails at most once per window.

import { getAdminAuth, getAdminDb, isAdminConfigured } from '../server/firebaseAdmin.js';
import { EmailDeliveryError, brevoConfigFromEnv, isBrevoConfigured, sendTransactionalEmail } from '../server/brevo.js';
import {
  ACTIVITY_EVENTS,
  ACTIVITY_KINDS,
  activityUrl,
  buildActivityEmail,
  humanStatus,
  shouldSendActivityEmail,
} from '../server/activityEmail.js';
import { resolveCorsOrigin } from '../server/settings.js';

const STATE_COLLECTION = 'activityEmailState';
const COLLECTION_FOR = { quotation: 'quotations', order: 'orders' };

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

function formatMoney(total, currency) {
  const amount = Number(total);
  if (!Number.isFinite(amount)) return '';
  return `${currency || 'UGX'} ${amount.toLocaleString('en-US')}`;
}

// Who the two sides of the document are, resolved from the document itself.
async function resolveParties(db, kind, doc) {
  if (kind === 'order') {
    let sellerId = doc.ownerId || '';
    if (!sellerId && doc.businessId) {
      const business = await db.collection('businesses').doc(doc.businessId).get().catch(() => null);
      sellerId = (business?.exists && business.data()?.ownerId) || '';
    }
    return { buyerId: doc.buyerId || '', sellerId };
  }
  let sellerId = doc.ownerId || '';
  if (!sellerId && doc.businessId) {
    const business = await db.collection('businesses').doc(doc.businessId).get().catch(() => null);
    sellerId = (business?.exists && business.data()?.ownerId) || '';
  }
  return { buyerId: doc.customerId || '', sellerId };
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
  const kind = typeof body.kind === 'string' ? body.kind.trim() : '';
  const event = typeof body.event === 'string' ? body.event.trim() : '';
  const id = typeof body.id === 'string' ? body.id.trim() : '';

  if (!ACTIVITY_KINDS.includes(kind)) {
    sendJson(response, 400, { sent: false, error: 'unsupported-kind' });
    return;
  }
  if (!(ACTIVITY_EVENTS[kind] || []).includes(event)) {
    sendJson(response, 400, { sent: false, error: 'unsupported-event' });
    return;
  }
  if (!id || id.length > 200) {
    sendJson(response, 400, { sent: false, error: 'invalid-id' });
    return;
  }

  try {
    const db = getAdminDb();
    const snap = await db.collection(COLLECTION_FOR[kind]).doc(id).get();
    if (!snap.exists) {
      // Missing and "not yours" answer identically so ids cannot be probed.
      sendJson(response, 404, { sent: false, error: 'not-found' });
      return;
    }
    const doc = snap.data() || {};
    const { buyerId, sellerId } = await resolveParties(db, kind, doc);

    if (caller.uid !== buyerId && caller.uid !== sellerId) {
      sendJson(response, 404, { sent: false, error: 'not-found' });
      return;
    }
    const recipientId = caller.uid === buyerId ? sellerId : buyerId;
    if (!recipientId || recipientId === caller.uid) {
      sendJson(response, 404, { sent: false, error: 'not-found' });
      return;
    }

    const stateRef = db.collection(STATE_COLLECTION).doc(`${kind}_${id}__${recipientId}__${event}`);
    const [stateSnap, recipientSnap] = await Promise.all([
      stateRef.get(),
      db.collection('users').doc(recipientId).get(),
    ]);
    const state = stateSnap.exists ? stateSnap.data() || {} : {};
    const recipient = recipientSnap.exists ? recipientSnap.data() || {} : {};

    const now = Date.now();
    const decision = shouldSendActivityEmail({
      kind,
      event,
      preferences: recipient.notificationPrefs || {},
      lastSentAt: millis(state.lastSentAt),
      now,
    });
    if (!decision.send) {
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

    const actorSnap = await db.collection('users').doc(caller.uid).get().catch(() => null);
    const actorName = (actorSnap?.exists && actorSnap.data()?.name) || caller.name || 'Someone';

    const title =
      kind === 'order'
        ? `Order ${doc.orderNumber || id}`
        : `Quotation ${doc.quotationNumber || id}`;
    const statusLabel = humanStatus(kind === 'order' && event === 'payment' ? doc.paymentStatus : doc.status);
    const origin = process.env.APP_ORIGIN || 'https://seedwelhub.vercel.app';

    const mail = buildActivityEmail({
      kind,
      event,
      recipientName,
      actorName,
      title,
      statusLabel,
      total: formatMoney(doc.total, doc.currency),
      note: doc.buyerResponse || '',
      url: activityUrl(kind, id, origin),
    });

    await sendTransactionalEmail({
      config: brevoConfigFromEnv(),
      to: recipientEmail,
      subject: mail.subject,
      htmlContent: mail.htmlContent,
      textContent: mail.textContent,
    });

    await stateRef
      .set({ lastSentAt: new Date(now), updatedAt: new Date(now) }, { merge: true })
      .catch(() => {});

    sendJson(response, 200, { sent: true, via: 'brevo' });
  } catch (error) {
    if (error instanceof EmailDeliveryError) {
      if (error.code === 'not-configured') {
        sendJson(response, 501, { sent: false, configured: false });
        return;
      }
      console.error(`[notify-activity] Brevo delivery failed (${error.code}, HTTP ${error.status || '-'})`);
      sendJson(response, 502, { sent: false, error: 'delivery-failed' });
      return;
    }
    console.error('[notify-activity] unexpected failure:', error?.code || error?.name || 'unknown');
    sendJson(response, 500, { sent: false, error: 'server-error' });
  }
}
