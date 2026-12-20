// Trusted cross-user notification policy.
//
// Pure functions shared by `api/notify.js` (the only way one account may
// notify another), the verification suite and — where useful — the client.
//
// Trust boundary: the Firestore rules only let a signed-in user create
// notifications addressed to themselves. Every "X did something for you"
// notification is created server-side by this policy's caller after the
// relationship checks below pass, so the notification bell cannot be used to
// spam or impersonate.

export const NOTIFY_TYPES = [
  'orders',
  'payments',
  'quotations',
  'invoices',
  'receipts',
  'messages',
  'groups',
  'reviews',
  'support',
  'security',
  'general',
];

export const NOTIFY_LIMITS = {
  titleMax: 200,
  messageMax: 1000,
  relatedKeys: [
    'route',
    'orderId',
    'orderNumber',
    'paymentId',
    'paymentProofId',
    'receiptId',
    'receiptNumber',
    'invoiceId',
    'invoiceNumber',
    'quotationId',
    'quotationNumber',
    'quotationRequestId',
    'conversationId',
    'groupId',
    'messageId',
    'productId',
    'serviceId',
    'businessId',
    'reviewId',
    'ticketId',
    'reportId',
    'paymentChannelId',
    'reviewerId',
    'reason',
    'buyerId',
    'ownerId',
  ],
};

export class NotifyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
    this.name = 'NotifyError';
  }
}

/** Bound and whitelist a notification payload. Throws `NotifyError` on abuse. */
export function sanitizeNotificationPayload(payload = {}) {
  const recipientId = String(payload.recipientId || '').trim();
  const title = String(payload.title || '').trim();
  const message = String(payload.message || '').trim();
  const type = String(payload.type || 'general').trim();
  if (!recipientId || recipientId.length > 128) {
    throw new NotifyError('invalid-recipient', 'Notification recipient is missing.');
  }
  if (!title || title.length > NOTIFY_LIMITS.titleMax) {
    throw new NotifyError('invalid-title', 'Notification title is missing or too long.');
  }
  if (!message || message.length > NOTIFY_LIMITS.messageMax) {
    throw new NotifyError('invalid-message', 'Notification message is missing or too long.');
  }
  if (!NOTIFY_TYPES.includes(type)) {
    throw new NotifyError('invalid-type', 'Unknown notification type.');
  }
  const related = {};
  const raw = payload.related && typeof payload.related === 'object' ? payload.related : {};
  for (const key of NOTIFY_LIMITS.relatedKeys) {
    const value = raw[key];
    if (value === undefined || value === null) continue;
    related[key] = typeof value === 'string' ? value.slice(0, 200) : value;
  }
  return { recipientId, title, message, type, related };
}

/**
 * Relationship check: may `callerUid` notify `recipientId` about `related`?
 *
 * `context` is fetched by the server handler and passed in so this stays pure:
 *   {
 *     conversationParticipantIds,   // for related.conversationId
 *     groupMemberIds,               // for related.groupId
 *     order,                        // { buyerId, ownerId, businessId } for related.orderId
 *     entityOwner,                  // ownerId of related product/service/business
 *     ticket,                       // { uid, ownerId } for related.ticketId
 *     report,                       // { reporterId } for related.reportId
 *     isServerInternal              // trusted internal dispatch (checkout, email hub)
 *   }
 */
export function canNotifyRecipient({ callerUid, recipientId, related = {}, context = {} }) {
  if (!callerUid || !recipientId) return { ok: false, reason: 'invalid' };
  if (callerUid === recipientId) return { ok: true, reason: 'self' };
  if (context.isServerInternal) return { ok: true, reason: 'internal' };

  const ids = context.conversationParticipantIds;
  if (related.conversationId && Array.isArray(ids)) {
    return ids.includes(callerUid) && ids.includes(recipientId)
      ? { ok: true, reason: 'conversation' }
      : { ok: false, reason: 'not-participant' };
  }

  const members = context.groupMemberIds;
  if (related.groupId && Array.isArray(members)) {
    return members.includes(callerUid) && members.includes(recipientId)
      ? { ok: true, reason: 'group' }
      : { ok: false, reason: 'not-member' };
  }

  const order = context.order;
  if (related.orderId && order) {
    const parties = [order.buyerId, order.ownerId].filter(Boolean);
    return parties.includes(callerUid) && parties.includes(recipientId)
      ? { ok: true, reason: 'order' }
      : { ok: false, reason: 'not-order-party' };
  }

  // Review on my listing → the reviewer may notify me (the owner).
  if (related.reviewId && context.entityOwner) {
    return context.entityOwner === recipientId
      ? { ok: true, reason: 'review-owner' }
      : { ok: false, reason: 'not-owner' };
  }

  const ticket = context.ticket;
  if (related.ticketId && ticket) {
    const parties = [ticket.uid, ticket.ownerId].filter(Boolean);
    return parties.includes(callerUid) && parties.includes(recipientId)
      ? { ok: true, reason: 'ticket' }
      : { ok: false, reason: 'not-ticket-party' };
  }

  const report = context.report;
  if (related.reportId && report) {
    return report.reporterId === callerUid
      ? { ok: true, reason: 'reporter' }
      : { ok: false, reason: 'not-reporter' };
  }

  // Account/security alerts are only ever self-notifications or internal.
  return { ok: false, reason: 'no-relationship' };
}

/**
 * Should this event also produce an email? Mirrors the product rule: emails are
 * a fallback for people who are not in the app and must never spam.
 * `preferences` is the recipient's `notificationPrefs` (Settings →
 * Notifications); missing prefs = on. Keys match the Settings categories.
 */
export function shouldSendEventEmail({ preferences = {}, type }) {
  if (preferences.all === false) return false;
  const prefKey =
    type === 'groups' ? 'messages'
      : type === 'reviews' ? 'business'
        : type === 'support' ? 'orders'
          : type === 'general' ? null
            : type;
  if (!prefKey) return true;
  return preferences[prefKey] !== false;
}
