import { createDoc, getById, patchDoc, queryOnce, subscribe as baseSubscribe } from './_base';
import {
  arrayRemove,
  arrayUnion,
  collection,
  db,
  deleteField,
  increment,
  limit as firestoreLimit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  where,
} from '../firebase/firestore';
import { COLLECTIONS, NOTIFICATION_TYPES } from '../utils/constants';
import { generateConversationId } from '../utils/ids';
import { messagePreview } from '../utils/chat';
import { createNotification } from './notificationService';

// The optional Brevo email ping is loaded lazily: messaging must keep working
// when the browser Firebase Auth SDK (or the network) is unavailable, and the
// service layer is exercised on its own in the verification suites.
function requestMessageEmail(conversationId) {
  import('../firebase/messageNotifications')
    .then((mod) => mod.requestMessageEmailNotification(conversationId))
    .catch(() => {});
}

const CONVERSATIONS = COLLECTIONS.CONVERSATIONS;
const MESSAGES = COLLECTIONS.MESSAGES;
const REPORTS = COLLECTIONS.REPORTS;

export function getConversation(id) {
  return getById(CONVERSATIONS, id);
}

/**
 * Accepts either a product id (legacy callers) or a snapshot
 * `{ id, name, price, currency, image }` from the product page.
 */
export function normalizeConversationContext(product) {
  if (!product) return null;
  if (typeof product === 'string') return { type: 'product', id: product };
  const id = product.id || product.productId;
  if (!id) return null;
  return {
    type: product.type === 'service' ? 'service' : 'product',
    id,
    name: product.name || product.title || '',
    price: product.price ?? null,
    currency: product.currency || '',
    image: product.image || product.imageUrl || '',
  };
}

/**
 * Finds or creates the direct conversation for two accounts.
 *
 * The document id is deterministic, so the same pair (and, when there is one,
 * the same product context) can never produce duplicate threads. Product
 * enquiries are scoped to the listing: asking a seller about two products
 * keeps two separate conversations instead of mixing them.
 */
export async function findOrCreateConversation(userA, userB, { product = null, meta = {} } = {}) {
  const context = normalizeConversationContext(product);
  const conversationId = generateConversationId(userA, userB, context?.id || '');

  const existing = await getById(CONVERSATIONS, conversationId);
  if (existing) return existing;

  // Back-compatibility: conversations created before product scoping use the
  // plain pair id. Reuse one when it is about the same listing (or when no
  // listing is involved at all) instead of orphaning the history.
  const legacyId = generateConversationId(userA, userB);
  if (legacyId !== conversationId) {
    const legacy = await getById(CONVERSATIONS, legacyId);
    if (legacy) {
      const sameListing = !context || legacy.sharedProductId === context.id;
      if (sameListing) return legacy;
    }
  }

  const conversation = await createDoc(
    CONVERSATIONS,
    {
      conversationId,
      participants: [userA, userB],
      participantIds: [userA, userB],
      lastMessage: '',
      lastMessageAt: serverTimestamp(),
      unreadCounts: { [userA]: 0, [userB]: 0 },
      type: 'direct',
      context: context || { type: 'direct' },
      typing: {},
      presence: {},
      muted: {},
      blockedBy: {},
      archivedBy: {},
      deletedFor: {},
      ...(context ? { sharedProductId: context.id } : {}),
      // Display info per participant (`displayName_<uid>` / `photoURL_<uid>`)
      // so each side of the thread can render the other person.
      ...meta,
    },
    conversationId
  );
  return conversation;
}

/**
 * Filtered + ordered queries need a composite Firestore index, which surfaced
 * as a generic network error on the Messages page. `queryOnce` now handles
 * this centrally (filter server-side, order client-side); these wrappers keep
 * the inbox and thread behaviour explicit.
 */
export async function getConversationsForUser(uid, count = 50) {
  return queryOnce(CONVERSATIONS, [
    where('participantIds', 'array-contains', uid),
  ], { orderBy: ['lastMessageAt', 'desc'], limit: Math.min(100, Math.max(1, Number(count) || 50)) });
}

/**
 * Sorting before slicing keeps the newest messages visible even when a
 * conversation has more than the display limit.
 */
export async function getMessages(conversationId, count = 100, viewerId = null) {
  const target = Math.max(1, Math.floor(Number(count) || 100));
  const windowSize = target > 200
    ? Math.min(10000, target * 2)
    : Math.min(500, Math.max(200, target * 3));
  // Server-bounded `where(conversationId) + limit(windowSize)` with NO server
  // `orderBy` (index-free), client sorted ascending and sliced to the latest
  // `count` messages.
  const messages = await queryOnce(MESSAGES, [
    where('conversationId', '==', conversationId),
  ], {
    orderBy: ['createdAt', 'asc'],
    limit: target,
    window: windowSize,
    tail: true,
  });
  const visible = viewerId
    ? messages.filter((message) => !(message.deletedFor || []).includes(viewerId))
    : messages;
  return visible.slice(-target);
}

/**
 * Bounded real-time feed: the newest `limit` messages of a conversation,
 * delivered oldest-first (same order as `getMessages`).
 *
 * The query is server-bounded (conversationId ==, createdAt desc, limit N) so
 * a thread with thousands of messages never re-downloads its whole history on
 * every write — the previous behaviour fetched up to the full thread every
 * poll tick. Requires the composite index declared in
 * `firestore.indexes.json` (messages: conversationId ASC, createdAt DESC).
 *
 * @returns {Function} unsubscribe
 */
export function watchMessages(conversationId, { limit: max = 100, viewerId = null } = {}, onUpdate, onError = null) {
  const cap = Math.max(1, Math.min(300, Math.floor(Number(max) || 100)));
  // Index-free bounded realtime subscription: `where(conversationId)` + server
  // `limit` window (~100 docs) sorted locally newest-first then reversed so the
  // chat renders oldest-first (same order as `getMessages`). No server-side
  // `orderBy` next to `where`, so zero composite index dependency.
  return baseSubscribe(
    MESSAGES,
    [where('conversationId', '==', conversationId)],
    {
      orderBy: ['createdAt', 'desc'],
      limit: cap,
      onData: (rows) => {
        const oldestFirst = [...(rows || [])].reverse();
        const visible = viewerId
          ? oldestFirst.filter((message) => !(message.deletedFor || []).includes(viewerId))
          : oldestFirst;
        onUpdate(visible);
      },
      onError: (error) => (onError ? onError(error) : null),
    }
  );
}

/**
 * Pagination for the thread view: the `count` messages immediately before
 * `beforeMessage` (inclusive boundary is exclusive). Client-side slicing keeps
 * this index-free and consistent with `getMessages`.
 */
export async function getOlderMessages(conversationId, beforeMessage, count = 50, viewerId = null) {
  const pageSize = Math.max(1, Math.floor(Number(count) || 50));
  const windowSize = Math.min(2000, Math.max(300, pageSize * 5));
  const all = await queryOnce(MESSAGES, [
    where('conversationId', '==', conversationId),
  ], { orderBy: ['createdAt', 'asc'], window: windowSize });
  const visible = viewerId
    ? all.filter((message) => !(message.deletedFor || []).includes(viewerId))
    : all;
  const anchorId = beforeMessage?.id;
  const anchorIndex = anchorId ? visible.findIndex((m) => m.id === anchorId) : -1;
  if (anchorIndex <= 0) return [];
  return visible.slice(Math.max(0, anchorIndex - pageSize), anchorIndex);
}

/** Does the thread hold messages older than the first one on screen? */
export async function hasOlderMessages(conversationId, oldestMessage, viewerId = null) {
  if (!oldestMessage) return false;
  const older = await getOlderMessages(conversationId, oldestMessage, 1, viewerId);
  return older.length > 0;
}

/**
 * Share a marketplace context card in a conversation — a product listing, an
 * order, or a quotation between the two parties. The card is a normal message
 * (`type: 'context'`) carrying a small, sanitised snapshot so the other side
 * sees what is being discussed without leaving the chat.
 */
export async function sendContextCard({
  conversationId,
  senderId,
  context,
  conversation = null,
}) {
  const safe = {
    kind: ['product', 'order', 'quotation'].includes(context?.kind) ? context.kind : 'product',
    id: String(context?.id || '').slice(0, 120),
    name: String(context?.name || '').slice(0, 160),
    price: Number(context?.price) || 0,
    currency: String(context?.currency || 'ZMW').slice(0, 8),
    image: String(context?.image || '').slice(0, 500),
    status: String(context?.status || '').slice(0, 40),
    detail: String(context?.detail || '').slice(0, 160),
  };
  return sendMessage({
    conversationId,
    senderId,
    type: 'context',
    text: '',
    context: safe,
    conversation,
  });
}

export async function sendMessage({
  conversationId,
  senderId,
  text = '',
  type = 'text',
  mediaUrl = '',
  // Callers that already hold the conversation document (the chat workspace)
  // pass it in so the participant/block check costs no extra read.
  conversation = null,
  ...data
}) {
  const thread = conversation || (await getById(CONVERSATIONS, conversationId));
  if (!thread) {
    const error = new Error('This conversation no longer exists.');
    error.code = 'conversation/not-found';
    throw error;
  }

  const participants = thread.participantIds || thread.participants || [];
  if (!participants.includes(senderId)) {
    const error = new Error('You are not a participant in this conversation.');
    error.code = 'conversation/forbidden';
    throw error;
  }

  const otherIds = participants.filter((uid) => uid && uid !== senderId);
  const blocked = thread.blockedBy || {};
  if (blocked[senderId] || otherIds.some((uid) => blocked[uid])) {
    // Enforced here, not only in the composer: the header UI can be bypassed by
    // calling the service directly, and the recipient may have blocked *me*.
    const error = new Error('This conversation is blocked. Unblock the user to keep messaging.');
    error.code = 'conversation/blocked';
    throw error;
  }

  const message = await createDoc(MESSAGES, {
    conversationId,
    senderId,
    text,
    type,
    mediaUrl,
    // Delivery / read receipts: the sender has obviously "delivered to" and
    // "read" their own message. Everyone else is added by markMessagesDelivered
    // and markMessagesRead as they receive / open the thread.
    deliveredTo: [senderId],
    readBy: [senderId],
    reactions: {},
    starredBy: [],
    ...data,
  });

  // Keep the inbox preview and ordering in sync with the message just sent.
  // The message itself has already been created, so an unusual failure while
  // updating the preview should not make the composer report a false failure.
  try {
    await updateConversationLastMessage(conversationId, messagePreview(message), {
      recipients: otherIds,
    });
  } catch (error) {
    console.warn('[SeedwelHub] Message sent but inbox preview was not updated:', error);
  }

  // Optional Brevo email for a recipient who is not in the app. Fire-and-forget
  // and server-side throttled; failure must never affect the send.
  requestMessageEmail(conversationId);

  // Raise an in-app notification for the other participant(s) so the message
  // lands in the header bell / push pipeline. Best effort and fire-and-forget:
  // notification trouble must never fail (or slow down) an actual send.
  notifyConversationMessageRecipients({
    conversationId,
    senderId,
    senderName: message.senderName || data.senderName,
    message,
  }).catch(() => {});

  return message;
}

/**
 * Creates "New message" / "Replied" notifications for everyone else in a
 * direct conversation. Respects the per-conversation mute and block flags and
 * skips the recipient when they are clearly looking at this thread right now
 * (they read it within the last few seconds — the open chat already shows the
 * message, so a notification would just be noise).
 *
 * NOTE: per-user notification preferences (Settings → Notifications) live on
 * the recipient's profile, which Firestore rules do not let the sender read,
 * so category filtering is enforced by the trusted server-side push service.
 */
async function notifyConversationMessageRecipients({
  conversationId,
  senderId,
  senderName = '',
  message,
}) {
  if (!conversationId || !senderId) return;
  const conversation = await getById(CONVERSATIONS, conversationId);
  if (!conversation) return;

  const recipients = (conversation.participantIds || conversation.participants || []).filter(
    (uid) => uid && uid !== senderId
  );
  if (!recipients.length) return;

  const preview = messagePreview(message);
  const sender = String(senderName || conversation[`displayName_${senderId}`] || '').trim() || 'Someone';
  const isReply = Boolean(message?.replyTo) && !message?.deleted;
  const title = isReply
    ? `Replied to your message: ${sender}`
    : `New message from ${sender}`;

  const now = Date.now();
  const recentReadMs = (timestamp) => {
    if (!timestamp) return 0;
    if (typeof timestamp.toMillis === 'function') return timestamp.toMillis();
    const parsed = new Date(timestamp).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  };

  for (const recipientId of recipients) {
    const muted = conversation.muted?.[recipientId];
    const blocked = conversation.blockedBy?.[recipientId];
    if (muted || blocked) continue;

    const lastReadMs = recentReadMs(conversation.lastReadBy?.[recipientId]);
    if (lastReadMs && now - lastReadMs < 20000) continue;

    // eslint-disable-next-line no-await-in-loop
    await createNotification({
      recipientId,
      title,
      message: preview,
      type: NOTIFICATION_TYPES.MESSAGES,
      related: {
        conversationId,
        messageId: message?.id || null,
      },
    }).catch(() => {});
  }
}

export async function markConversationRead(conversationId, uid) {
  return patchDoc(CONVERSATIONS, conversationId, {
    [`lastReadBy.${uid}`]: serverTimestamp(),
    // The exact unread badge lives on the conversation; opening the thread
    // clears this user's counter.
    [`unreadCounts.${uid}`]: 0,
  });
}

/** Archives/unarchives a thread for one user only. */
export async function archiveConversation(conversationId, uid, archived = true) {
  if (!uid) throw new Error('Sign in to archive this conversation.');
  return patchDoc(CONVERSATIONS, conversationId, {
    [`archivedBy.${uid}`]: archived ? serverTimestamp() : deleteField(),
  });
}

/**
 * Deletes a conversation from ONE user's inbox. The other participant keeps
 * their copy, the messages stay intact, and the next incoming message restores
 * the thread for whoever removed it.
 */
export async function deleteConversationForUser(conversationId, uid) {
  if (!uid) throw new Error('Sign in to delete this conversation.');
  return patchDoc(CONVERSATIONS, conversationId, {
    [`deletedFor.${uid}`]: serverTimestamp(),
    [`archivedBy.${uid}`]: deleteField(),
    [`unreadCounts.${uid}`]: 0,
  });
}

/**
 * Updates the inbox preview. When the recipients are known (a direct send) this
 * also maintains their unread counter and un-hides the thread if they had
 * deleted it from their own view — a new message always brings it back.
 */
export async function updateConversationLastMessage(conversationId, message, { recipients = [] } = {}) {
  const patch = {
    lastMessage: message,
    lastMessageAt: serverTimestamp(),
  };
  for (const uid of recipients) {
    if (!uid) continue;
    patch[`unreadCounts.${uid}`] = increment(1);
    patch[`deletedFor.${uid}`] = deleteField();
  }
  return patchDoc(CONVERSATIONS, conversationId, patch);
}

// ---------------------------------------------------------------------------
// Message actions — edit, delete, react, star, pin, report.
//
// Every action works on the shared `messages` collection, so direct chats and
// groups reuse them unchanged.
// ---------------------------------------------------------------------------

/** Edits the sender's own text message (kept in place with an "edited" mark). */
export async function editMessage(message, text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) throw new Error('Message text cannot be empty.');
  return patchDoc(MESSAGES, message.id, {
    text: trimmed,
    edited: true,
    editedAt: serverTimestamp(),
  });
}

/** Soft-deletes a message so replies quoting it stay comprehensible. */
export async function deleteMessage(message) {
  return patchDoc(MESSAGES, message.id, {
    deleted: true,
    text: '',
    mediaUrl: '',
    mediaName: '',
    mediaSize: 0,
    reactions: {},
    edited: false,
    deletedAt: serverTimestamp(),
  });
}

/** Persists a toggled reaction map (computed by utils/chat.toggleReactionMap). */
export async function setReactions(message, reactions) {
  return patchDoc(MESSAGES, message.id, { reactions: reactions || {} });
}

/** Stars / unstars a message for one user (personal, per-user bookmarks). */
export async function toggleStarMessage(message, uid, starred) {
  return patchDoc(MESSAGES, message.id, {
    starredBy: starred ? arrayUnion(uid) : arrayRemove(uid),
  });
}

/** Pins / unpins a message. Pinned banners link back to the original. */
export async function setPinnedMessage(message, pinned, uid) {
  return patchDoc(MESSAGES, message.id, {
    pinned: Boolean(pinned),
    pinnedBy: uid,
    pinnedAt: pinned ? serverTimestamp() : deleteField(),
  });
}

/** Files a message report for the admin review queue. */
export async function reportMessage({ message, reporterId, reason = '', note = '' }) {
  if (!reason) throw new Error('Please choose a reason for the report.');
  return createDoc(REPORTS, {
    type: 'message',
    targetId: message.id,
    reporterId,
    reason,
    note: String(note || '').slice(0, 1000),
    senderId: message.senderId || '',
    conversationId: message.conversationId || null,
    groupId: message.groupId || null,
    snippet: messagePreview(message).slice(0, 200),
    status: 'submitted',
  });
}

/** Files a whole-conversation report (harassment, spam threads, …). */
export async function reportConversation({ conversation, reporterId, reason = '', note = '' }) {
  if (!reason) throw new Error('Please choose a reason for the report.');
  return createDoc(REPORTS, {
    type: 'conversation',
    targetId: conversation.id,
    reporterId,
    reason,
    note: String(note || '').slice(0, 1000),
    snippet: String(conversation.lastMessage || '').slice(0, 200),
    status: 'submitted',
  });
}

// ---------------------------------------------------------------------------
// Delivery & read receipts.
// ---------------------------------------------------------------------------

/**
 * Marks incoming messages as delivered to `uid`. Called while polling so the
 * sender's single tick becomes a double tick as soon as the recipient's client
 * fetches the thread — no Firestore listeners required.
 */
export async function markMessagesDelivered(messages, uid) {
  if (!uid) return 0;
  const targets = (messages || []).filter(
    (m) => m.senderId !== uid && !(m.deliveredTo || []).includes(uid) && !m.deleted
  );
  await Promise.all(
    targets.map((m) => patchDoc(MESSAGES, m.id, { deliveredTo: arrayUnion(uid) }))
  );
  return targets.length;
}

/**
 * Marks incoming messages as READ — only when the viewer is actually looking
 * at the latest messages (at the bottom of the thread).
 */
export async function markMessagesRead(messages, uid) {
  if (!uid) return 0;
  const targets = (messages || []).filter(
    (m) => m.senderId !== uid && !(m.readBy || []).includes(uid) && !m.deleted
  );
  await Promise.all(
    targets.map((m) => patchDoc(MESSAGES, m.id, { readBy: arrayUnion(uid) }))
  );
  return targets.length;
}

// ---------------------------------------------------------------------------
// Conversation-level presence, typing and preferences.
//
// These write small maps (`typing`, `presence`, `muted`, `blockedBy`) onto the
// conversation document, which participants may already update — so no new
// Firestore rules are needed for them.
// ---------------------------------------------------------------------------

/** Raises/lowers this user's typing flag on the conversation. */
export async function setConversationTyping(conversationId, uid, typing) {
  return patchDoc(CONVERSATIONS, conversationId, {
    [`typing.${uid}`]: typing ? serverTimestamp() : deleteField(),
  });
}

/** Presence heartbeat — "online" is a timestamp fresher than ~90 seconds. */
export async function setConversationPresence(conversationId, uid) {
  return patchDoc(CONVERSATIONS, conversationId, {
    [`presence.${uid}`]: serverTimestamp(),
  });
}

/** Mutes/unmutes notifications for this conversation, per user. */
export async function setConversationMuted(conversationId, uid, muted) {
  return patchDoc(CONVERSATIONS, conversationId, {
    [`muted.${uid}`]: Boolean(muted),
  });
}

/** Blocks/unblocks the OTHER participant from this conversation. */
export async function setConversationBlocked(conversationId, uid, blocked) {
  return patchDoc(CONVERSATIONS, conversationId, {
    [`blockedBy.${uid}`]: Boolean(blocked),
  });
}

/** Hides the conversation's existing messages for this account only. */
export async function clearConversation(conversationId, viewerId) {
  if (!viewerId) throw new Error('Sign in to clear this conversation.');
  const messages = await getMessages(conversationId, 10000, viewerId);
  await Promise.all(messages.map((message) => patchDoc(MESSAGES, message.id, {
    deletedFor: arrayUnion(viewerId),
  })));
  await patchDoc(CONVERSATIONS, conversationId, {
    [`lastClearedAt.${viewerId}`]: serverTimestamp(),
    [`lastReadBy.${viewerId}`]: serverTimestamp(),
  });
  return messages.length;
}

/** Conversation settings sheet (e.g. notification preferences). */
export async function updateConversationSettings(conversationId, data) {
  return patchDoc(CONVERSATIONS, conversationId, data);
}
