import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  ACTIVE_GRACE_MS,
  EMAIL_BATCH_WINDOW_MS,
  buildMessageEmail,
  shouldSendMessageEmail,
} from '../server/messageEmail.js';

let passed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
};

const NOW = 1_800_000_000_000;
const conversation = {
  participantIds: ['buyer_1', 'seller_1'],
  lastMessage: 'Is this still available?',
  lastReadBy: {},
  muted: {},
  blockedBy: {},
};

const decide = (overrides = {}) =>
  shouldSendMessageEmail({ conversation, recipientId: 'seller_1', now: NOW, ...overrides });

console.log('\nWHEN A MESSAGE EARNS AN EMAIL');

check('a normal message to an inactive recipient sends one email', () => {
  const result = decide();
  assert.deepEqual(result, { send: true, reason: 'ok' });
});

check('in-app notifications stay primary: a recent read suppresses the email', () => {
  const active = {
    ...conversation,
    lastReadBy: { seller_1: NOW - 30_000 },
  };
  assert.deepEqual(
    shouldSendMessageEmail({ conversation: active, recipientId: 'seller_1', now: NOW }),
    { send: false, reason: 'active' }
  );
  // Just past the grace window it is allowed again.
  const stale = {
    ...conversation,
    lastReadBy: { seller_1: NOW - ACTIVE_GRACE_MS - 1000 },
  };
  assert.equal(
    shouldSendMessageEmail({ conversation: stale, recipientId: 'seller_1', now: NOW }).send,
    true
  );
});

check('a muted conversation never emails', () => {
  const muted = { ...conversation, muted: { seller_1: true } };
  assert.deepEqual(
    shouldSendMessageEmail({ conversation: muted, recipientId: 'seller_1', now: NOW }),
    { send: false, reason: 'muted' }
  );
});

check('a blocked conversation never emails', () => {
  const blocked = { ...conversation, blockedBy: { seller_1: true } };
  assert.deepEqual(
    shouldSendMessageEmail({ conversation: blocked, recipientId: 'seller_1', now: NOW }),
    { send: false, reason: 'blocked' }
  );
});

check('Settings → Notifications can switch message emails off', () => {
  assert.deepEqual(
    shouldSendMessageEmail({
      conversation,
      recipientId: 'seller_1',
      preferences: { messages: false },
      now: NOW,
    }),
    { send: false, reason: 'preference-off' }
  );
  assert.equal(
    shouldSendMessageEmail({
      conversation,
      recipientId: 'seller_1',
      preferences: { messages: true },
      now: NOW,
    }).send,
    true
  );
});

check('bursts are batched: one email per window per conversation/recipient', () => {
  assert.deepEqual(
    shouldSendMessageEmail({
      conversation,
      recipientId: 'seller_1',
      lastSentAt: NOW - 60_000,
      now: NOW,
    }),
    { send: false, reason: 'throttled' }
  );
  assert.equal(
    shouldSendMessageEmail({
      conversation,
      recipientId: 'seller_1',
      lastSentAt: NOW - EMAIL_BATCH_WINDOW_MS - 1,
      now: NOW,
    }).send,
    true
  );
});

check('only a participant can be emailed, and missing input never sends', () => {
  assert.deepEqual(
    shouldSendMessageEmail({ conversation, recipientId: 'stranger', now: NOW }),
    { send: false, reason: 'not-participant' }
  );
  assert.equal(shouldSendMessageEmail({ conversation: null, recipientId: 'x', now: NOW }).send, false);
  assert.equal(shouldSendMessageEmail({ conversation, recipientId: '', now: NOW }).send, false);
});

console.log('\nMESSAGE EMAIL TEMPLATE');

const mail = buildMessageEmail({
  recipientName: 'Chanda Mwale',
  senderName: 'Seedwel <Buyer>',
  preview: 'Is this still available? <script>alert(1)</script>',
  count: 3,
  conversationId: 'buyer_1_seller_1_prod_coffee',
  productName: 'Robusta Coffee 1kg',
});

check('batched subject counts the messages', () => {
  assert.equal(mail.subject, '3 new messages from Seedwel <Buyer> on Seedwel Hub');
  assert.equal(
    buildMessageEmail({ senderName: 'Alice', count: 1, conversationId: 'x' }).subject,
    'New message from Alice on Seedwel Hub'
  );
});

check('links straight to the conversation', () => {
  assert.match(mail.textContent, /https:\/\/seedwelhub\.vercel\.app\/messages\/buyer_1_seller_1_prod_coffee/);
  assert.ok(mail.htmlContent.includes('Open conversation'));
});

check('escapes user content and never injects a tracking pixel', () => {
  assert.doesNotMatch(mail.htmlContent, /<script>alert/);
  assert.match(mail.htmlContent, /&lt;script&gt;/);
  assert.doesNotMatch(mail.htmlContent, /width="1"|height="1"/i);
  assert.doesNotMatch(mail.htmlContent, /<script/i);
});

check('tells the recipient how to stop the emails', () => {
  assert.match(mail.textContent, /Settings → Notifications/);
  assert.match(mail.htmlContent, /Settings → Notifications/);
});

console.log('\nWIRING');

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const api = await read('api/notify-message.js');
const client = await read('src/firebase/messageNotifications.js');
const service = await read('src/services/messageService.js');

check('the endpoint re-reads the conversation instead of trusting the client', () => {
  assert.match(api, /verifyIdToken/);
  assert.match(api, /conversations'\)\.doc\(conversationId\)/);
  assert.match(api, /participants\.includes\(caller\.uid\)/);
  assert.match(api, /shouldSendMessageEmail/);
  // Unknown and unauthorised threads answer identically.
  assert.match(api, /404, \{ sent: false, error: 'not-found' \}/);
});

check('the endpoint answers 501 when Brevo is not configured', () => {
  assert.match(api, /configured: false/);
  assert.match(api, /501/);
});

check('unsubscribe preferences come from the recipient document', () => {
  assert.match(api, /notificationPrefs/);
  assert.match(api, /users'\)\.doc\(recipientId\)/);
});

check('the client pings the endpoint lazily and is allowed to fail', () => {
  assert.match(service, /import\('..\/firebase\/messageNotifications'\)/);
  assert.match(service, /\.catch\(\(\) => \{\}\)/);
  assert.match(client, /APP_ORIGIN/);
  assert.match(client, /keepalive: true/);
});

check('no Brevo secret or Admin credential reaches the browser', async () => {
  for (const source of [client, service]) {
    assert.doesNotMatch(source, /BREVO_API_KEY|FIREBASE_PRIVATE_KEY|FIREBASE_SERVICE_ACCOUNT/);
    assert.doesNotMatch(source, /from ['"]firebase-admin/);
  }
});

console.log(`\n${passed} message-email checks passed.`);
