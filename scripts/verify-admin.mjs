import assert from 'node:assert/strict';
import { resetStore, store } from './firestore-mock.mjs';

// ---------------------------------------------------------------------------
// Admin control centre: platform counts, report investigations lifecycle,
// audit logging, and payment-channel management with private details masked.
// ---------------------------------------------------------------------------

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const C = await import('../src/utils/constants.js');
const {
  getPlatformCounts, updateReportStatus, maskAccountDetails,
  listPaymentChannels, upsertPaymentChannel, setPaymentChannelAccount, getAuditLogs,
} = await import('../src/services/adminService.js');

console.log('\nREPORTS & INVESTIGATIONS');

await check('the investigation lifecycle has the required statuses', () => {
  assert.deepEqual(C.REPORT_STATUSES, [
    'Submitted', 'Under Review', 'Awaiting Evidence', 'Action Taken', 'Escalated', 'Closed',
  ]);
});

await check('unknown statuses are rejected', async () => {
  resetStore();
  const reports = store.get(C.COLLECTIONS.REPORTS) || new Map();
  reports.set('r1', { id: 'r1', title: 'Fake listing', reporterId: 'u1', status: 'Submitted' });
  store.set(C.COLLECTIONS.REPORTS, reports);
  await assert.rejects(
    () => updateReportStatus('r1', 'Guilty', { actorId: 'admin1' }),
    (err) => err.code === 'report/invalid-status'
  );
});

await check('status transitions write history, audit the action and notify the reporter', async () => {
  resetStore();
  const reports = store.get(C.COLLECTIONS.REPORTS) || new Map();
  reports.set('r1', { id: 'r1', title: 'Fake listing', reporterId: 'u1', status: 'Submitted' });
  store.set(C.COLLECTIONS.REPORTS, reports);

  const updated = await updateReportStatus('r1', 'Under Review', {
    actorId: 'admin1', note: 'Checking the seller account',
  });
  assert.equal(updated.status, 'Under Review');
  const stored = store.get(C.COLLECTIONS.REPORTS).get('r1');
  assert.equal(stored.status, 'Under Review');
  assert.equal(stored.statusHistory.length, 1);
  assert.equal(stored.statusHistory[0].status, 'Under Review');

  const logs = store.get(C.COLLECTIONS.AUDIT_LOGS);
  assert.ok(logs && [...logs.values()].some((l) => l.action === 'report.status'));
  const notifs = store.get(C.COLLECTIONS.NOTIFICATIONS);
  assert.ok([...(notifs?.values() || [])].some((n) => n.recipientId === 'u1' && /under review/i.test(n.message)));

  await updateReportStatus('r1', 'Escalated', { actorId: 'admin1', note: 'Lawful escalation' });
  const after = store.get(C.COLLECTIONS.REPORTS).get('r1');
  assert.equal(after.status, 'Escalated');
  assert.equal(after.statusHistory.length, 2, 'history accumulates — evidence/record preserved');
});

console.log('\nPLATFORM COUNTS');

await check('dashboard counts are exact totals without document scans', async () => {
  resetStore();
  store.set(C.COLLECTIONS.USERS, new Map([['u1', {}], ['u2', {}], ['u3', {}]]));
  store.set(C.COLLECTIONS.ORDERS, new Map([['o1', {}]]));
  const counts = await getPlatformCounts();
  assert.equal(counts.users, 3);
  assert.equal(counts.orders, 1);
  assert.equal(typeof counts.products, 'number');
});

console.log('\nPAYMENT CHANNELS — PRIVATE DETAILS MASKED');

await check('account details are masked (last 4 only)', () => {
  const masked = maskAccountDetails({
    accountName: 'Seedwel Collections',
    accountNumber: '0091 2345 6789',
    bankName: 'Zanaco',
    mobileNumber: '+260970000000',
    instructions: 'Use your order number as reference',
  });
  assert.equal(masked.accountNumberMasked, '•••• 6789');
  assert.equal(masked.mobileNumberMasked, '•••• 0000');
  assert.ok(!JSON.stringify(masked).includes('0091'), 'full account number must never appear');
});

await check('channel listing never exposes raw account numbers', async () => {
  resetStore();
  const { id: channelId } = await upsertPaymentChannel(
    { type: 'mobile_money', label: 'Airtel Money' },
    { actorId: 'admin1' }
  );
  await setPaymentChannelAccount({
    channelId,
    accountName: 'Seedwel Hub',
    accountNumber: '9988776655',
    mobileNumber: '9988776655',
  }, { actorId: 'admin1' });

  const channels = await listPaymentChannels();
  assert.equal(channels.length, 1);
  const serialised = JSON.stringify(channels);
  assert.ok(!serialised.includes('9988776655'), 'raw account numbers must never leave the service');
  assert.ok(serialised.includes('•••• 6655'));
});

await check('channel and account changes are audit-logged', async () => {
  const logs = await getAuditLogs({ action: 'payment_channel', count: 20 });
  assert.ok(logs.some((l) => l.action === 'payment_channel.create'));
  assert.ok(logs.some((l) => l.action === 'payment_channel.account_create'));
});

console.log(`\n${passed} assertions passed.`);
