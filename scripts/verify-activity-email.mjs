import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ACTIVITY_EMAIL_WINDOW_MS,
  activityUrl,
  buildActivityEmail,
  humanStatus,
  shouldSendActivityEmail,
} from '../server/activityEmail.js';
import { referenceHref, referenceSummary, isReferenceKind } from '../src/utils/references.js';
import { MESSAGE_TYPES, messagePreview } from '../src/utils/chat.js';

let passed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
};

const NOW = 1_800_000_000_000;
const decide = (overrides = {}) =>
  shouldSendActivityEmail({ kind: 'order', event: 'status', now: NOW, ...overrides });

console.log('\nQUOTATION / ORDER EMAIL POLICY');

await check('a status change mails an opted-in recipient once', () => {
  assert.deepEqual(decide(), { send: true, reason: 'ok' });
});

await check('Settings → Notifications wins per category', () => {
  assert.deepEqual(decide({ preferences: { orders: false } }), { send: false, reason: 'preference-off' });
  assert.deepEqual(
    shouldSendActivityEmail({ kind: 'quotation', event: 'sent', preferences: { quotations: false }, now: NOW }),
    { send: false, reason: 'preference-off' }
  );
  // Turning off the other category must not silence this one.
  assert.equal(
    shouldSendActivityEmail({ kind: 'quotation', event: 'sent', preferences: { orders: false }, now: NOW }).send,
    true
  );
});

await check('the same event cannot mail twice inside the window', () => {
  const first = decide({ lastSentAt: NOW - ACTIVITY_EMAIL_WINDOW_MS - 1 });
  assert.deepEqual(first, { send: true, reason: 'ok' });
  const second = decide({ lastSentAt: NOW - 60_000 });
  assert.deepEqual(second, { send: false, reason: 'throttled' });
});

await check('unknown kinds and events send nothing', () => {
  assert.deepEqual(decide({ kind: 'invoice' }), { send: false, reason: 'unsupported-kind' });
  assert.deepEqual(decide({ event: 'refunded' }), { send: false, reason: 'unsupported-event' });
  assert.deepEqual(decide({ kind: 'quotation', event: 'placed' }), {
    send: false,
    reason: 'unsupported-event',
  });
});

console.log('\nBRANDED EMAIL');

await check('the subject and body carry the number, status and total', () => {
  const mail = buildActivityEmail({
    kind: 'order',
    event: 'status',
    actorName: 'Ann',
    recipientName: 'Ben',
    title: 'Order SW-1042',
    statusLabel: 'Shipped',
    total: 'UGX 120,000',
    url: 'https://seedwelhub.vercel.app/order/abc',
  });
  assert.match(mail.subject, /Order SW-1042/);
  assert.match(mail.htmlContent, /Shipped/);
  assert.match(mail.htmlContent, /UGX 120,000/);
  assert.match(mail.htmlContent, /https:\/\/seedwelhub\.vercel\.app\/order\/abc/);
  assert.match(mail.textContent, /Ann/);
  assert.match(mail.textContent, /Status: Shipped/);
});

await check('user-supplied text is escaped, never injected', () => {
  const mail = buildActivityEmail({
    kind: 'quotation',
    event: 'accepted',
    actorName: '<script>alert(1)</script>',
    note: '<img src=x onerror=alert(1)>',
    title: 'Quotation "Q1"',
  });
  assert.doesNotMatch(mail.htmlContent, /<script>/);
  assert.doesNotMatch(mail.htmlContent, /<img src=x/);
  assert.match(mail.htmlContent, /&lt;script&gt;/);
});

await check('statuses and urls are readable', () => {
  assert.equal(humanStatus('payment_submitted'), 'Payment submitted');
  assert.equal(humanStatus(''), '');
  assert.equal(activityUrl('order', 'o1'), 'https://seedwelhub.vercel.app/order/o1');
  assert.equal(activityUrl('quotation', 'q1', 'https://x.test'), 'https://x.test/quotation/q1');
});

await check('an unknown event cannot be templated', () => {
  assert.throws(() => buildActivityEmail({ kind: 'order', event: 'nope' }), /Unsupported/);
});

console.log('\nREFERENCE CARDS');

const order = { id: 'o1', orderNumber: 'SW-7', status: 'Shipped', paymentStatus: 'paid', total: 5000, createdAt: NOW };
const quotation = { id: 'q1', quotationNumber: 'Q-9', status: 'sent', total: 12000, validUntil: NOW };

await check('order summaries expose reference, status, payment and total', () => {
  const summary = referenceSummary('order', order);
  assert.equal(summary.title, 'Order SW-7');
  assert.equal(summary.status, 'Shipped');
  assert.match(summary.payment, /Payment paid/);
  assert.match(summary.total, /5,000/);
  assert.equal(summary.href, '/order/o1');
});

await check('quotation summaries expose the label, total and expiry', () => {
  const summary = referenceSummary('quotation', quotation);
  assert.equal(summary.title, 'Quotation Q-9');
  assert.equal(summary.status, 'Sent');
  assert.match(summary.meta, /Valid until/);
  assert.equal(summary.href, '/quotation/q1');
});

await check('missing documents and unknown kinds degrade safely', () => {
  assert.equal(referenceSummary('order', null), null);
  assert.equal(isReferenceKind('order'), true);
  assert.equal(isReferenceKind('invoice'), false);
  assert.equal(referenceHref('quotation', ''), null);
});

await check('quotation and order are real message types with previews', () => {
  assert.equal(MESSAGE_TYPES.QUOTATION, 'quotation');
  assert.equal(MESSAGE_TYPES.ORDER, 'order');
  assert.match(messagePreview({ type: 'quotation', text: '' }), /Quotation/);
  assert.match(messagePreview({ type: 'order', text: '' }), /Order/);
});

console.log('\nWIRING');

const [api, client, service, orderService, workspace, bubble, menus] = await Promise.all([
  readFile(new URL('../api/notify-activity.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/firebase/activityNotifications.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/services/quotationService.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/services/orderService.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/components/chat/ChatWorkspace.jsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/components/chat/MessageBubble.jsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/navigation/menus.js', import.meta.url), 'utf8'),
]);

await check('the endpoint authenticates, re-reads the document and hides probes', () => {
  assert.match(api, /verifyIdToken/);
  assert.match(api, /collection\(COLLECTION_FOR\[kind\]\)/);
  assert.match(api, /404/);
  assert.match(api, /not-found/);
  assert.match(api, /501/);
});

await check('the endpoint derives the recipient from the document, not the request', () => {
  assert.match(api, /resolveParties/);
  assert.match(api, /caller\.uid !== buyerId && caller\.uid !== sellerId/);
  assert.doesNotMatch(api, /body\.recipient/);
});

await check('only supported events reach Brevo', () => {
  assert.match(api, /ACTIVITY_EVENTS\[kind\]/);
  assert.match(api, /shouldSendActivityEmail/);
});

await check('the client ping is lazy, native-aware and cannot throw', () => {
  assert.match(client, /Capacitor\.isNativePlatform/);
  assert.match(client, /keepalive: true/);
  assert.match(client, /catch \{/);
  assert.match(service, /import\('\.\.\/firebase\/activityNotifications'\)/);
  assert.match(service, /\.catch\(\(\) => \{\}\)/);
  assert.match(orderService, /pingActivityEmail\('order', id, 'status'\)/);
  assert.match(orderService, /pingActivityEmail\('order', id, 'payment'\)/);
});

await check('quotation sent / accepted / declined trigger their emails', () => {
  assert.match(service, /pingActivityEmail\('quotation', quotation\.id, 'sent'\)/);
  assert.match(service, /accepted \? 'accepted' : 'rejected'/);
});

await check('the thread renders reference cards and offers both pickers', () => {
  assert.match(bubble, /<ReferenceCard/);
  assert.match(workspace, /<ReferencePicker/);
  assert.match(workspace, /Share a quotation/);
  assert.match(workspace, /Share an order/);
});

await check('the inbox badge reads unread conversations', () => {
  assert.match(menus, /badge: 'messages'/);
});

await check('no Brevo secret or Admin credential reaches the browser', async () => {
  for (const source of [client, service, orderService, workspace, bubble]) {
    assert.doesNotMatch(source, /BREVO_API_KEY|FIREBASE_PRIVATE_KEY|FIREBASE_SERVICE_ACCOUNT/);
    assert.doesNotMatch(source, /from ['"]firebase-admin/);
  }
});

console.log(`\n${passed} activity-email checks passed.`);
