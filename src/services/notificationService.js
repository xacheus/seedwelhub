import { createDoc, getById, patchDoc, queryOnce } from './_base';
import { where, orderBy, limit } from '../firebase/firestore';
import { COLLECTIONS } from '../utils/constants';
import { serverTimestamp } from '../firebase/firestore';
import { getCurrentUser } from '../firebase/auth';
import { apiFetch, canFallback } from './_api';

const COL = COLLECTIONS.NOTIFICATIONS;

/**
 * Create a notification.
 *
 * Self-addressed notifications are written directly. Cross-user notifications
 * ("new order for you", "payment confirmed", …) go through the trusted server
 * endpoint `api/notify.js`, which verifies the relationship between the two
 * accounts and rate-limits the sender — the Firestore rules only allow clients
 * to notify themselves, so the bell can never be used to spam or impersonate.
 *
 * When the deployment has no server configured (local development) we fall
 * back to a direct write, matching the app's established fallback policy.
 * Callers treat notifications as best-effort: failures never break the action
 * that triggered them.
 */
export async function createNotification({ recipientId, title, message, type = 'general', related = {} }) {
  const me = getCurrentUser()?.uid || null;
  const crossUser = me && recipientId && me !== recipientId;
  if (crossUser) {
    const result = await apiFetch('/api/notify', {
      body: { recipientId, title, message, type, related },
    });
    if (result.ok && result.json?.notification) return result.json.notification;
    if (!canFallback(result)) {
      // Forbidden / rate-limited / rejected — do NOT bypass the policy with a
      // direct write; swallow quietly like every other best-effort notify.
      return null;
    }
    // fall through: server not configured (local development)
  }
  return createDoc(COL, {
    recipientId,
    title,
    message,
    type,
    read: false,
    related,
    createdAt: serverTimestamp(),
  });
}

export function getNotificationsForUser(uid, count = 100) {
  return queryOnce(COL, [where('recipientId', '==', uid)], {
    orderBy: ['createdAt', 'desc'],
    limit: count,
  });
}

export function getUnreadNotificationsForUser(uid) {
  return queryOnce(
    COL,
    [where('recipientId', '==', uid), where('read', '==', false)],
    { orderBy: ['createdAt', 'desc'] }
  );
}

export async function createNotification({ recipientId, title, message, type = 'general', related = {} }) {
  return createDoc(COL, {
    recipientId,
    title,
    message,
    type,
    read: false,
    related,
    createdAt: serverTimestamp(),
  });
}

export async function markNotificationRead(id) {
  return patchDoc(COL, id, { read: true });
}

export async function markAllRead(uid) {
  const items = await getUnreadNotificationsForUser(uid);
  const results = [];
  for (const item of items) {
    results.push(await patchDoc(COL, item.id, { read: true }));
  }
  return results;
}

export async function deleteNotification(id) {
  return patchDoc(COL, id, { deleted: true });
}

export async function countUnread(uid) {
  const items = await getUnreadNotificationsForUser(uid);
  return items.length;
}
