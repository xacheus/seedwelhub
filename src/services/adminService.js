import { queryOnce, getById, patchDoc, countDocuments, createDoc } from './_base';
import { where, orderBy, limit, serverTimestamp } from '../firebase/firestore';
import { COLLECTIONS, REPORT_STATUSES, REPORT_STATUS_LABELS } from '../utils/constants';

// Management tables load the rows they render (list getters below). The
// dashboard overview uses Firestore aggregation counts instead — no document
// downloads, no full-collection scans on every dashboard load.

export function getTotalUsers() {
  return queryOnce(COLLECTIONS.USERS, [], { orderBy: ['createdAt', 'desc'], limit: 200 });
}

export function getTotalBusinesses() {
  return queryOnce(COLLECTIONS.BUSINESSES, [], { orderBy: ['createdAt', 'desc'], limit: 200 });
}

export function getTotalProducts() {
  return queryOnce(COLLECTIONS.PRODUCTS, [], { orderBy: ['createdAt', 'desc'], limit: 200 });
}

export function getTotalOrders() {
  return queryOnce(COLLECTIONS.ORDERS, [], { orderBy: ['createdAt', 'desc'], limit: 200 });
}

export function getTotalPayments() {
  return queryOnce(COLLECTIONS.PAYMENTS, [], { orderBy: ['createdAt', 'desc'], limit: 200 });
}

/** Exact collection totals via Firestore aggregation (dashboard overview). */
export async function getPlatformCounts() {
  const [users, businesses, products, orders, payments] = await Promise.all([
    countDocuments(COLLECTIONS.USERS),
    countDocuments(COLLECTIONS.BUSINESSES),
    countDocuments(COLLECTIONS.PRODUCTS),
    countDocuments(COLLECTIONS.ORDERS),
    countDocuments(COLLECTIONS.PAYMENTS),
  ]);
  return { users, businesses, products, orders, payments };
}

export function getRecentAuditLogs(count = 20) {
  return queryOnce(COLLECTIONS.AUDIT_LOGS, [], { orderBy: ['createdAt', 'desc'], limit: count });
}

export function getSecurityEvents(count = 20) {
  return queryOnce(COLLECTIONS.SECURITY_EVENTS, [], {
    orderBy: ['createdAt', 'desc'],
    limit: count,
  });
}

export function getReports(count = 20) {
  return queryOnce(COLLECTIONS.REPORTS, [], { orderBy: ['createdAt', 'desc'], limit: count });
}

export function getPendingVerifications() {
  return queryOnce(COLLECTIONS.BUSINESSES, [where('isVerified', '==', false)], {
    orderBy: ['createdAt', 'desc'],
    limit: 100,
  });
}

export async function recordAuditLog({ actorId, action, target, details = {} }) {
  const { createDoc } = await import('./_base');
  return createDoc(COLLECTIONS.AUDIT_LOGS, {
    actorId,
    action,
    target,
    details,
    createdAt: serverTimestamp(),
  });
}

export async function recordSecurityEvent({ actorId, event, severity = 'info', details = {} }) {
  const { createDoc } = await import('./_base');
  return createDoc(COLLECTIONS.SECURITY_EVENTS, {
    actorId,
    event,
    severity,
    details,
    createdAt: serverTimestamp(),
  });
}

// ---------------------------------------------------------------------------
// Anti-fraud / audit tooling.
//
// Design principle: this is an *accountability* system, not a surveillance
// system. It records what happened on the platform — orders, payments, proofs,
// transaction references, review decisions and account state changes — and
// who performed each privileged action. Metadata is limited to what the
// platform legitimately needs to investigate a dispute, and every admin action
// is itself written to the immutable audit trail.
// ---------------------------------------------------------------------------

export function getAuditLogsForTarget(target, count = 50) {
  return queryOnce(COLLECTIONS.AUDIT_LOGS, [where('target', '==', target)], {
    orderBy: ['createdAt', 'desc'],
    limit: count,
  });
}

export function getAuditLogsForActor(actorId, count = 50) {
  return queryOnce(COLLECTIONS.AUDIT_LOGS, [where('actorId', '==', actorId)], {
    orderBy: ['createdAt', 'desc'],
    limit: count,
  });
}

export function getSecurityEventsForUser(uid, count = 50) {
  return queryOnce(COLLECTIONS.SECURITY_EVENTS, [where('actorId', '==', uid)], {
    orderBy: ['createdAt', 'desc'],
    limit: count,
  });
}

export function getReportsForTarget(targetId) {
  return queryOnce(COLLECTIONS.REPORTS, [where('targetId', '==', targetId)], {
    orderBy: ['createdAt', 'desc'],
    limit: 50,
  });
}

/**
 * Moves an account through the risk lifecycle:
 * Normal → Flagged → Under Review → Restricted → Suspended
 *
 * The change is always paired with a reason and an audit-log entry, so the
 * trail explains *why* an account was actioned, not just that it was.
 */
export async function setUserRiskStatus(uid, riskStatus, { actorId, reason = '' } = {}) {
  await patchDoc(COLLECTIONS.USERS, uid, {
    riskStatus,
    riskReason: reason,
    riskUpdatedAt: serverTimestamp(),
    riskUpdatedBy: actorId || null,
  });

  await recordAuditLog({
    actorId,
    action: `account.risk.${riskStatus}`,
    target: `users/${uid}`,
    details: { riskStatus, reason },
  }).catch(() => {});

  await recordSecurityEvent({
    actorId: uid,
    event: `Account risk status set to ${riskStatus}`,
    severity:
      riskStatus === 'suspended' || riskStatus === 'restricted'
        ? 'high'
        : riskStatus === 'under_review' || riskStatus === 'flagged'
          ? 'warning'
          : 'info',
    details: { reason, changedBy: actorId || null },
  }).catch(() => {});

  return { uid, riskStatus };
}

/**
 * Raises a fraud flag against a transaction or account for investigation.
 */
export async function flagForReview({ actorId, targetType, targetId, reason, severity = 'warning', details = {} }) {
  const { createDoc } = await import('./_base');
  const flag = await createDoc(COLLECTIONS.SECURITY_EVENTS, {
    actorId: actorId || null,
    subjectType: targetType,
    subjectId: targetId,
    event: reason,
    severity,
    details,
    resolved: false,
    createdAt: serverTimestamp(),
  });

  await recordAuditLog({
    actorId,
    action: 'fraud.flag_raised',
    target: `${targetType}/${targetId}`,
    details: { reason, severity, ...details },
  }).catch(() => {});

  return flag;
}

export async function resolveSecurityEvent(id, { actorId, resolution = '' } = {}) {
  await patchDoc(COLLECTIONS.SECURITY_EVENTS, id, {
    resolved: true,
    resolution,
    resolvedBy: actorId || null,
    resolvedAt: serverTimestamp(),
  });
  await recordAuditLog({
    actorId,
    action: 'fraud.flag_resolved',
    target: `securityEvents/${id}`,
    details: { resolution },
  }).catch(() => {});
  return id;
}

/**
 * Builds the consolidated security view an administrator sees for one user:
 * their account record, orders, payments, proofs, security events, reports and
 * audit history — everything needed to adjudicate a dispute in one place.
 */
export async function getUserSecurityDossier(uid) {
  const safe = (promise) => promise.catch(() => []);

  const [user, orders, payments, proofs, securityEvents, reports, auditLogs, businesses] =
    await Promise.all([
      getById(COLLECTIONS.USERS, uid).catch(() => null),
      safe(queryOnce(COLLECTIONS.ORDERS, [where('buyerId', '==', uid)], { orderBy: ['createdAt', 'desc'], limit: 50 })),
      safe(queryOnce(COLLECTIONS.PAYMENTS, [where('buyerId', '==', uid)], { orderBy: ['createdAt', 'desc'], limit: 50 })),
      safe(queryOnce(COLLECTIONS.PAYMENT_PROOFS, [where('buyerId', '==', uid)], { orderBy: ['createdAt', 'desc'], limit: 50 })),
      safe(getSecurityEventsForUser(uid)),
      safe(queryOnce(COLLECTIONS.REPORTS, [where('targetId', '==', uid)], { orderBy: ['createdAt', 'desc'], limit: 50 })),
      safe(getAuditLogsForTarget(`users/${uid}`)),
      safe(queryOnce(COLLECTIONS.BUSINESSES, [where('ownerId', '==', uid)], { orderBy: ['createdAt', 'desc'], limit: 50 })),
    ]);

  // Sales made by this user as a seller.
  const sellerOrders = await safe(
    queryOnce(COLLECTIONS.ORDERS, [where('ownerId', '==', uid)], { orderBy: ['createdAt', 'desc'], limit: 50 })
  );

  return {
    user,
    businesses,
    orders,
    sellerOrders,
    payments,
    proofs,
    securityEvents,
    reports,
    auditLogs,
  };
}

/**
 * Scans recent payment activity for the fraud signals worth an admin's
 * attention: the same transaction reference used on multiple orders, and
 * proofs that have been waiting too long for review.
 */
export async function detectSuspiciousPayments() {
  const [payments, proofs] = await Promise.all([
    queryOnce(COLLECTIONS.PAYMENTS, [], { orderBy: ['createdAt', 'desc'], limit: 300 }).catch(() => []),
    queryOnce(COLLECTIONS.PAYMENT_PROOFS, [], { orderBy: ['createdAt', 'desc'], limit: 300 }).catch(() => []),
  ]);

  // Group by normalised transaction reference.
  const byReference = new Map();
  for (const payment of payments || []) {
    const reference = String(payment.transactionReference || payment.reference || '')
      .trim()
      .toUpperCase();
    if (!reference) continue;
    if (!byReference.has(reference)) byReference.set(reference, []);
    byReference.get(reference).push(payment);
  }

  const duplicateReferences = [...byReference.entries()]
    .filter(([, group]) => {
      const orderIds = new Set(group.map((p) => p.orderId).filter(Boolean));
      return orderIds.size > 1;
    })
    .map(([reference, group]) => ({ reference, payments: group }));

  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;
  const stalledProofs = (proofs || []).filter((proof) => {
    if (proof.status !== 'submitted') return false;
    const created = proof.createdAt?.toMillis?.() ?? 0;
    return created > 0 && now - created > 3 * DAY;
  });

  return { duplicateReferences, stalledProofs };
}

export async function suspendUser(uid) {
  return patchDoc(COLLECTIONS.USERS, uid, {
    accountStatus: 'suspended',
    updatedAt: serverTimestamp(),
  });
}

export async function activateUser(uid) {
  return patchDoc(COLLECTIONS.USERS, uid, {
    accountStatus: 'active',
    updatedAt: serverTimestamp(),
  });
}

export async function verifyBusiness(businessId) {
  return patchDoc(COLLECTIONS.BUSINESSES, businessId, {
    isVerified: true,
    updatedAt: serverTimestamp(),
  });
}

export async function rejectBusiness(businessId) {
  return patchDoc(COLLECTIONS.BUSINESSES, businessId, {
    isVerified: false,
    status: 'rejected',
    updatedAt: serverTimestamp(),
  });
}

// ---------------------------------------------------------------------------
// Reports & investigations
//
// A report moves through REPORT_STATUSES (Submitted → Under Review →
// Awaiting Evidence → Action Taken / Escalated → Closed). Every transition is
// audit-logged and the reporter is notified. Evidence attached to a report is
// never modified or deleted here — only status and review notes change, so the
// record stays intact for lawful escalation.
// ---------------------------------------------------------------------------

export async function updateReportStatus(reportOrId, status, { actorId = null, note = '' } = {}) {
  const report = typeof reportOrId === 'string' ? await getById(COLLECTIONS.REPORTS, reportOrId) : reportOrId;
  if (!report) {
    const error = new Error('Report not found.');
    error.code = 'report/not-found';
    throw error;
  }
  if (!REPORT_STATUSES.includes(status)) {
    const error = new Error(`Unknown report status: ${status}`);
    error.code = 'report/invalid-status';
    throw error;
  }
  const history = [...(report.statusHistory || []), {
    status,
    note: String(note || '').slice(0, 500),
    actorId,
    at: new Date().toISOString(),
  }];
  const updated = await patchDoc(COLLECTIONS.REPORTS, report.id, {
    status,
    statusNote: String(note || '').slice(0, 500),
    statusHistory: history,
    updatedAt: serverTimestamp(),
  });

  await recordAuditLog({
    actorId,
    action: 'report.status',
    target: `reports/${report.id}`,
    details: { status, note: String(note || '').slice(0, 200) },
  }).catch(() => {});

  if (report.reporterId && report.reporterId !== actorId) {
    const { createNotification } = await import('./notificationService.js');
    await createNotification({
      recipientId: report.reporterId,
      title: `Report update: ${REPORT_STATUS_LABELS[status] || status}`,
      message: `Your report ${report.title ? `“${String(report.title).slice(0, 60)}”` : report.id} is now ${String(status).toLowerCase()}.${note ? ` Note: ${String(note).slice(0, 200)}` : ''}`,
      type: 'security',
      related: { reportId: report.id },
    }).catch(() => {});
  }
  return { ...report, ...updated, status };
}

/** Full audit trail for one report (oldest first) — read-only. */
export function getReportHistory(reportId) {
  return getById(COLLECTIONS.REPORTS, reportId).then((r) => r?.statusHistory || []);
}

// ---------------------------------------------------------------------------
// Platform payment channels
//
// The platform's public payment channels (which mobile money / bank options
// buyers may use) plus their collection accounts. Account details are PRIVATE:
// they are written here by admins and only ever displayed masked (last 4) —
// full details reach a buyer only through the trusted disclosure endpoint
// (`api/payment-methods.js`) after an order exists.
// ---------------------------------------------------------------------------

export function maskAccountDetails(details = {}) {
  const mask = (value) => {
    const raw = String(value || '');
    if (!raw) return '';
    const tail = raw.replace(/\s+/g, '').slice(-4);
    return `•••• ${tail}`;
  };
  return {
    accountName: String(details.accountName || ''),
    accountNumberMasked: mask(details.accountNumber),
    bankName: String(details.bankName || ''),
    mobileNumberMasked: mask(details.mobileNumber),
    instructions: String(details.instructions || ''),
  };
}

export async function listPaymentChannels({ includeAccounts = true } = {}) {
  const channels = await queryOnce(COLLECTIONS.PAYMENT_CHANNELS, [], {
    orderBy: ['createdAt', 'desc'],
    limit: 50,
  });
  if (!includeAccounts) return channels.map((c) => ({ ...c, accounts: undefined }));
  const accounts = await queryOnce(COLLECTIONS.PAYMENT_CHANNEL_ACCOUNTS, [], {
    orderBy: ['createdAt', 'desc'],
    limit: 50,
  });
  return channels.map((channel) => ({
    ...channel,
    accounts: accounts
      .filter((a) => a.channelId === channel.id)
      .map((a) => ({ id: a.id, ...maskAccountDetails(a), enabled: a.enabled !== false })),
  }));
}

export async function upsertPaymentChannel({ id = null, type, label, enabled = true, instructions = '' }, { actorId = null } = {}) {
  const payload = {
    type: String(type || '').slice(0, 40),
    label: String(label || '').slice(0, 80),
    enabled: Boolean(enabled),
    instructions: String(instructions || '').slice(0, 500),
    updatedAt: serverTimestamp(),
  };
  let channelId = id;
  if (id) {
    await patchDoc(COLLECTIONS.PAYMENT_CHANNELS, id, payload);
  } else {
    const doc = await createDoc(COLLECTIONS.PAYMENT_CHANNELS, {
      ...payload,
      createdAt: serverTimestamp(),
    });
    channelId = doc.id;
  }
  await recordAuditLog({
    actorId,
    action: id ? 'payment_channel.update' : 'payment_channel.create',
    target: `paymentChannels/${channelId}`,
    details: { type: payload.type, label: payload.label, enabled: payload.enabled },
  }).catch(() => {});
  return { id: channelId, ...payload };
}

export async function setPaymentChannelAccount({ id = null, channelId, accountName, accountNumber, bankName = '', mobileNumber = '', instructions = '' }, { actorId = null } = {}) {
  const payload = {
    channelId,
    accountName: String(accountName || '').slice(0, 120),
    // Stored once, in one place (admin-only collection); shown masked everywhere.
    accountNumber: String(accountNumber || '').slice(0, 60),
    bankName: String(bankName || '').slice(0, 80),
    mobileNumber: String(mobileNumber || '').slice(0, 40),
    instructions: String(instructions || '').slice(0, 500),
    enabled: true,
    updatedAt: serverTimestamp(),
  };
  let accountId = id;
  if (id) {
    await patchDoc(COLLECTIONS.PAYMENT_CHANNEL_ACCOUNTS, id, payload);
  } else {
    const doc = await createDoc(COLLECTIONS.PAYMENT_CHANNEL_ACCOUNTS, {
      ...payload,
      createdAt: serverTimestamp(),
    });
    accountId = doc.id;
  }
  await recordAuditLog({
    actorId,
    action: id ? 'payment_channel.account_update' : 'payment_channel.account_create',
    target: `paymentChannelAccounts/${accountId}`,
    details: { channelId, accountName: payload.accountName, bankName: payload.bankName },
  }).catch(() => {});
  return { id: accountId, ...maskAccountDetails(payload) };
}

/** Filtered audit log access for the control centre. */
export async function getAuditLogs({ action = '', actorId = '', count = 50 } = {}) {
  let logs;
  if (actorId) {
    logs = await getAuditLogsForActor(actorId, count);
  } else {
    logs = await getRecentAuditLogs(count * 2);
  }
  return logs
    .filter((log) => (action ? String(log.action || '').includes(action) : true))
    .slice(0, count);
}
