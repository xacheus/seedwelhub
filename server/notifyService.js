// Trusted cross-user notification creation.
//
// Used by `api/notify.js`. The client cannot write notifications for other
// users (Firestore rules restrict creates to self) — every "someone did
// something for you" notification passes through this service, which:
//
//   1. sanitises the payload (utils/notifyPolicy),
//   2. verifies the caller actually has a relationship with the recipient,
//   3. rate-limits the caller (Firestore `rateLimits/{uid}` counter),
//   4. writes the notification with the Admin SDK,
//   5. hands the finished event to the push/email dispatcher (Stage 3).
//
// `isServerInternal: true` is used only by other trusted server flows (checkout,
// payment review endpoints) — never by a client request.

import {
  sanitizeNotificationPayload,
  canNotifyRecipient,
  NotifyError,
} from '../src/utils/notifyPolicy.js';

export const NOTIFY_RATE_LIMIT = { maxPerHour: 120 };

/** Fetch the relationship context a permission decision needs. */
export async function loadNotifyContext(adminDb, callerUid, related = {}) {
  const context = {};
  if (related.conversationId) {
    const snap = await adminDb.collection('conversations').doc(related.conversationId).get();
    context.conversationParticipantIds = snap.exists
      ? snap.data().participantIds || snap.data().participants || []
      : null;
  }
  if (related.groupId) {
    const snap = await adminDb.collection('groups').doc(related.groupId).get();
    const data = snap.exists ? snap.data() : null;
    context.groupMemberIds = data
      ? [...(data.memberIds || []), data.creatorId, ...(data.adminIds || [])].filter(Boolean)
      : null;
  }
  if (related.orderId) {
    const snap = await adminDb.collection('orders').doc(related.orderId).get();
    context.order = snap.exists
      ? {
          buyerId: snap.data().buyerId,
          ownerId: snap.data().ownerId,
          businessId: snap.data().businessId,
        }
      : null;
  }
  if (related.reviewId && (related.productId || related.businessId)) {
    const collection = related.productId ? 'products' : 'businesses';
    const id = related.productId || related.businessId;
    const snap = await adminDb.collection(collection).doc(id).get();
    context.entityOwner = snap.exists ? snap.data().ownerId : null;
  }
  if (related.ticketId) {
    const snap = await adminDb.collection('supportTickets').doc(related.ticketId).get();
    context.ticket = snap.exists
      ? { uid: snap.data().uid, ownerId: snap.data().ownerId }
      : null;
  }
  if (related.reportId) {
    const snap = await adminDb.collection('reports').doc(related.reportId).get();
    context.report = snap.exists ? { reporterId: snap.data().reporterId } : null;
  }
  return context;
}

/** Firestore-backed hourly rate limit (server-written; rules deny client access). */
export async function checkRateLimit(adminDb, uid, { bucket = 'notify', maxPerHour = NOTIFY_RATE_LIMIT.maxPerHour, now = Date.now() } = {}) {
  const ref = adminDb.collection('rateLimits').doc(`${bucket}_${uid}`);
  const snap = await ref.get();
  const data = snap.exists ? snap.data() : null;
  const windowStart = data?.windowStart ? new Date(data.windowStart).getTime() : 0;
  const inWindow = now - windowStart < 60 * 60 * 1000;
  const count = inWindow ? Number(data.count) || 0 : 0;
  if (count >= maxPerHour) {
    throw new NotifyError('rate-limited', 'Too many requests. Try again later.');
  }
  await ref.set(
    {
      windowStart: inWindow ? new Date(windowStart) : new Date(now),
      count: count + 1,
      updatedAt: new Date(now),
    },
    { merge: true }
  );
}

/**
 * Create one trusted notification.
 *
 * @param {object} input
 * @param {FirebaseFirestore.Firestore} input.adminDb
 * @param {string} [input.callerUid]  the acting user (omit for internal flows)
 * @param {object} input.payload      { recipientId, title, message, type, related }
 * @param {boolean} [input.isServerInternal]
 * @param {Function} [input.dispatch] async ({ notification }) → push/email side effects
 */
export async function createTrustedNotification({
  adminDb,
  callerUid = null,
  payload,
  isServerInternal = false,
  dispatch = null,
  now = Date.now(),
}) {
  const clean = sanitizeNotificationPayload(payload);
  const caller = callerUid || (isServerInternal ? 'server' : null);
  if (!caller) throw new NotifyError('unauthenticated', 'Sign in to send notifications.');

  if (!isServerInternal && callerUid !== clean.recipientId) {
    const context = await loadNotifyContext(adminDb, callerUid, clean.related);
    const decision = canNotifyRecipient({
      callerUid,
      recipientId: clean.recipientId,
      related: clean.related,
      context,
    });
    if (!decision.ok) {
      throw new NotifyError('forbidden', 'You cannot notify this user.');
    }
    await checkRateLimit(adminDb, callerUid, { bucket: 'notify', now });
  }

  const notification = {
    ...clean,
    read: false,
    createdBy: caller,
    createdAt: new Date(now),
    updatedAt: new Date(now),
  };
  const ref = await adminDb.collection('notifications').add(notification);
  const stored = { id: ref.id, ...notification };
  if (typeof dispatch === 'function') {
    await dispatch({ notification: stored }).catch(() => {});
  }
  return stored;
}

export { NotifyError };

/**
 * Post-notification hook used by `api/notify.js` after the trusted write:
 * push + transactional email via `server/eventEmail.js`. Kept here so the API
 * layer's dynamic import (`../server/notifyService.js#createEventDispatcher`)
 * resolves to a real implementation.
 */
import { createEventDispatcher as makeEventDispatcher } from './eventEmail.js';

export function createEventDispatcher(options = {}) {
  return makeEventDispatcher(options);
}
