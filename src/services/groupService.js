import { createDoc, getById, patchDoc, queryOnce, saveDoc } from './_base';
import {
  arrayRemove,
  arrayUnion,
  deleteField,
  increment,
  serverTimestamp,
  where,
} from '../firebase/firestore';
import { COLLECTIONS, NOTIFICATION_TYPES } from '../utils/constants';
import { sortByTimestamp } from '../utils/format';
import { messagePreview } from '../utils/chat';
import { createNotification } from './notificationService';

const GROUPS = COLLECTIONS.GROUPS;
const MEMBERS = COLLECTIONS.GROUP_MEMBERS;
const MESSAGES = COLLECTIONS.MESSAGES;
const REPORTS = COLLECTIONS.REPORTS;

export function getGroup(id) {
  return getById(GROUPS, id);
}

export function getGroupsForUser(uid) {
  return queryOnce(MEMBERS, [where('uid', '==', uid)], { orderBy: ['createdAt', 'desc'], limit: 100 });
}

/**
 * Groups where `uid` is a current member, straight off the group document's
 * `memberIds` list (kept in sync by join/leave/add/remove). Used by the
 * forward-to-group picker. Legacy groups without `memberIds` still surface
 * through getGroupsForUser — callers merge the two results.
 */
export function getGroupsWhereMember(uid) {
  return queryOnce(GROUPS, [where('memberIds', 'array-contains', uid)], { orderBy: ['createdAt', 'desc'], limit: 100 });
}

export function getPublicGroups() {
  return queryOnce(GROUPS, [where('visibility', '==', 'public')], {
    orderBy: ['createdAt', 'desc'],
    limit: 60,
  });
}

export async function createGroup({ creatorId, name, image = '', description = '', category = '', visibility = 'public' }) {
  const group = await createDoc(GROUPS, {
    name,
    image,
    description,
    category,
    visibility,
    creatorId,
    memberCount: 1,
    // `memberIds` / `adminIds` mirror the membership collection so security
    // rules can check membership/admin rights without a query (rules cannot
    // query collections).
    memberIds: [creatorId],
    adminIds: [creatorId],
    // Group permissions: everyone can post by default; admins can lock this.
    permissions: { whoCanSend: 'all' },
    announcement: null,
    typing: {},
    presence: {},
  });
  await createDoc(MEMBERS, {
    groupId: group.id,
    uid: creatorId,
    role: 'admin',
    status: 'active',
    joinedAt: serverTimestamp(),
  });
  return group;
}

export async function joinGroup(groupId, uid, { name = '' } = {}) {
  const ref = await createDoc(MEMBERS, {
    groupId,
    uid,
    role: 'member',
    status: 'active',
    name,
    joinedAt: serverTimestamp(),
  });
  await patchDoc(GROUPS, groupId, {
    memberIds: arrayUnion(uid),
    memberCount: increment(1),
  });
  return ref;
}

export async function leaveGroup(groupId, uid) {
  const members = await queryOnce(MEMBERS, [
    where('groupId', '==', groupId),
    where('uid', '==', uid),
  ], { limit: 1 });
  for (const m of members) {
    await saveDoc(MEMBERS, m.id, { ...m, status: 'left' });
  }
  await patchDoc(GROUPS, groupId, {
    memberIds: arrayRemove(uid),
    adminIds: arrayRemove(uid),
    memberCount: increment(-1),
  });
  await maybeReassignLastAdmin(groupId, uid);
  return true;
}

export function getGroupMembers(groupId) {
  return queryOnce(MEMBERS, [where('groupId', '==', groupId), where('status', '==', 'active')], { limit: 200 });
}

// ---------------------------------------------------------------------------
// Admin controls — add/remove members, promote/demote, settings, announcements.
//
// "Authorized admins only" is enforced twice: the caller checks rights before
// offering the action in the UI, and the Firestore rules re-check it against
// the group document's `adminIds` before accepting the write.
// ---------------------------------------------------------------------------

async function assertGroupAdmin(group, actorId) {
  const admins = group.adminIds || [];
  const isCreator = group.creatorId && group.creatorId === actorId;
  if (!isCreator && !admins.includes(actorId)) {
    throw new Error('Only group admins can do that.');
  }
}

/** Adds a member directly (admin action). Works by Seedwel Hub user ID. */
export async function addGroupMember(group, uid, { name = '', addedBy = '' } = {}) {
  if (!uid) throw new Error('Please enter the member’s Seedwel ID.');
  await assertGroupAdmin(group, addedBy);
  const existing = await queryOnce(MEMBERS, [
    where('groupId', '==', group.id),
    where('uid', '==', uid),
  ], { limit: 1 });
  if (existing.length) {
    const m = existing[0];
    if (m.status === 'active') throw new Error('That user is already a member.');
    await saveDoc(MEMBERS, m.id, { ...m, status: 'active', joinedAt: serverTimestamp() });
  } else {
    await createDoc(MEMBERS, {
      groupId: group.id,
      uid,
      role: 'member',
      status: 'active',
      name,
      addedBy,
      joinedAt: serverTimestamp(),
    });
  }
  await patchDoc(GROUPS, group.id, {
    memberIds: arrayUnion(uid),
    memberCount: increment(1),
  });
  return true;
}

/** Removes a member (admin only). The membership doc is kept for audit. */
export async function removeGroupMember(group, member, actorId) {
  await assertGroupAdmin(group, actorId);
  if (member.role === 'admin' && (group.adminIds || []).length <= 1) {
    throw new Error('Promote another admin first — a group cannot be left without an admin.');
  }
  await saveDoc(MEMBERS, member.id, { ...member, status: 'removed', removedAt: serverTimestamp() });
  await patchDoc(GROUPS, group.id, {
    memberIds: arrayRemove(member.uid),
    adminIds: arrayRemove(member.uid),
    memberCount: increment(-1),
  });
  return true;
}

/** Grants admin rights (admin only). */
export async function promoteToAdmin(group, member, actorId) {
  await assertGroupAdmin(group, actorId);
  await saveDoc(MEMBERS, member.id, { ...member, role: 'admin' });
  await patchDoc(GROUPS, group.id, { adminIds: arrayUnion(member.uid) });
  return true;
}

/** Revokes admin rights (admin only; the creator stays admin). */
export async function demoteFromAdmin(group, member, actorId) {
  await assertGroupAdmin(group, actorId);
  if (group.creatorId === member.uid) {
    throw new Error('The group creator cannot be demoted.');
  }
  await saveDoc(MEMBERS, member.id, { ...member, role: 'member' });
  await patchDoc(GROUPS, group.id, { adminIds: arrayRemove(member.uid) });
  return true;
}

/**
 * When an admin leaves, ensure at least one active admin remains: promote the
 * earliest remaining active member if this was the last one.
 */
async function maybeReassignLastAdmin(groupId, leavingUid) {
  const group = await getById(GROUPS, groupId);
  if (!group) return;
  const admins = (group.adminIds || []).filter((id) => id !== leavingUid);
  if (admins.length) return;
  const members = await getGroupMembers(groupId);
  const remaining = sortByTimestamp(
    members.filter((m) => m.uid !== leavingUid),
    'joinedAt',
    'asc'
  );
  const target = remaining[0];
  if (!target) return;
  await saveDoc(MEMBERS, target.id, { ...target, role: 'admin' });
  await patchDoc(GROUPS, groupId, { adminIds: arrayUnion(target.uid) });
}

/** Group settings — name, description, category, visibility, permissions. */
export async function updateGroupSettings(group, data, actorId) {
  await assertGroupAdmin(group, actorId);
  const allowed = {};
  for (const key of ['name', 'description', 'category', 'visibility', 'image', 'permissions']) {
    if (data[key] !== undefined) allowed[key] = data[key];
  }
  if (!Object.keys(allowed).length) throw new Error('Nothing to update.');
  return patchDoc(GROUPS, group.id, allowed);
}

/**
 * Updates ONLY the group photo (admin only).
 *
 * The image is uploaded by the caller first; this patches the existing group
 * document in place so no duplicate group record is ever created, and every
 * screen reading `group.image` picks up the new URL on the next read.
 */
export async function updateGroupPhoto(group, imageUrl, actorId) {
  await assertGroupAdmin(group, actorId);
  return patchDoc(GROUPS, group.id, {
    image: String(imageUrl || ''),
    photoUpdatedAt: serverTimestamp(),
    photoUpdatedBy: actorId,
  });
}

/** Updates ONLY the group description (admin only). */
export async function updateGroupDescription(group, description, actorId) {
  await assertGroupAdmin(group, actorId);
  return patchDoc(GROUPS, group.id, {
    description: String(description || '').slice(0, 300),
  });
}

/** Sets or clears the group announcement banner (admin only). */
export async function setGroupAnnouncement(group, text, actorId) {
  await assertGroupAdmin(group, actorId);
  const trimmed = String(text || '').trim();
  return patchDoc(GROUPS, group.id, {
    announcement: trimmed
      ? { text: trimmed.slice(0, 500), updatedAt: serverTimestamp(), updatedBy: actorId }
      : null,
  });
}

/** Files a group report for the admin review queue. */
export async function reportGroup({ group, reporterId, reason = '', note = '' }) {
  if (!reason) throw new Error('Please choose a reason for the report.');
  return createDoc(REPORTS, {
    type: 'group',
    targetId: group.id,
    reporterId,
    reason,
    note: String(note || '').slice(0, 1000),
    groupName: group.name || '',
    status: 'submitted',
  });
}

/** Mutes/unmutes this group for one member (stored on their membership doc). */
export async function setMemberGroupMuted(memberDoc, muted) {
  return saveDoc(MEMBERS, memberDoc.id, { ...memberDoc, muted: Boolean(muted) });
}

// ---------------------------------------------------------------------------
// Group chat feed.
// ---------------------------------------------------------------------------

/**
 * Same index-free approach as direct messages: fetch by group only, then sort
 * locally and keep the newest `count` messages. A server-side orderBy next to
 * the groupId filter would require a composite index.
 */
export async function getGroupMessages(groupId, count = 100) {
  const target = Math.max(1, Math.floor(Number(count) || 100));
  const windowSize = Math.min(1000, Math.max(200, target * 3));
  const messages = await queryOnce(MESSAGES, [where('groupId', '==', groupId)], {
    orderBy: ['createdAt', 'asc'],
    limit: target,
    window: windowSize,
    tail: true,
  });
  return sortByTimestamp(messages, 'createdAt', 'asc').slice(-target);
}

export async function sendGroupMessage({
  groupId,
  senderId,
  text = '',
  type = 'text',
  mediaUrl = '',
  ...data
}) {
  const message = await createDoc(MESSAGES, {
    groupId,
    senderId,
    text,
    type,
    mediaUrl,
    deliveredTo: [senderId],
    readBy: [senderId],
    reactions: {},
    starredBy: [],
    ...data,
  });

  // Keep the group list ordering / preview in sync (same best-effort approach
  // as direct conversations — a preview failure must not fail the send).
  try {
    await patchDoc(GROUPS, groupId, {
      lastMessage: messagePreview(message),
      lastMessageAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('[SeedwelHub] Group message sent but group preview was not updated:', error);
  }

  // Notify the other group members through the notification centre / bell so
  // group activity reaches them even when they are not in the thread.
  // Best-effort and fire-and-forget: failures never fail the actual send.
  notifyGroupMessageMembers({
    groupId,
    senderId,
    senderName: message.senderName || data.senderName,
    message,
  }).catch(() => {});

  return message;
}

/**
 * Creates "New message in {group}" / "{name} replied in {group}" notifications
 * for the group's members.
 *
 * Membership mute flags are stored on each member's own groupMembers document,
 * which Firestore rules only let the member themselves read, so per-member
 * mutes and per-user notification preferences are enforced by the trusted
 * server-side push service; the client notifies all current members and never
 * the sender. Sending is capped at a sane group size to keep writes bounded.
 */
async function notifyGroupMessageMembers({ groupId, senderId, senderName = '', message }) {
  if (!groupId || !senderId) return;
  const group = await getById(GROUPS, groupId);
  if (!group) return;

  const members = (group.memberIds || []).filter((uid) => uid && uid !== senderId);
  if (!members.length || members.length > 300) return;

  const preview = messagePreview(message);
  const sender = String(senderName || '').trim() || 'A member';
  const isReply = Boolean(message?.replyTo) && !message?.deleted;
  const groupName = String(group.name || '').trim() || 'the group';
  const title = isReply ? `${sender} replied in ${groupName}` : `New message in ${groupName}`;

  for (const recipientId of members) {
    // eslint-disable-next-line no-await-in-loop
    await createNotification({
      recipientId,
      title,
      message: preview,
      type: NOTIFICATION_TYPES.MESSAGES,
      related: {
        groupId,
        messageId: message?.id || null,
      },
    }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// Group presence & typing — small maps on the group document.
// ---------------------------------------------------------------------------

export async function setGroupTyping(groupId, uid, typing) {
  return patchDoc(GROUPS, groupId, {
    [`typing.${uid}`]: typing ? serverTimestamp() : deleteField(),
  });
}

export async function setGroupPresence(groupId, uid) {
  return patchDoc(GROUPS, groupId, {
    [`presence.${uid}`]: serverTimestamp(),
  });
}
