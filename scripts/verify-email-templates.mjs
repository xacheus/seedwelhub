import assert from 'node:assert/strict';

// ---------------------------------------------------------------------------
// Transactional email templates (25) + notification dispatcher + FCM push
// sender, tested with injected fetch and an in-memory Firestore-shaped fake.
// No network, no credentials — the shapes and policy decisions are what
// matter: 25 server-built templates, preference gating, idempotent delivery,
// lifecycle routing, and dead-token pruning.
// ---------------------------------------------------------------------------

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const { EMAIL_TEMPLATES, sendEventEmail, sendOrderEmails, createEventDispatcher } =
  await import('../server/eventEmail.js');
const pushService = await import('../server/pushService.js');

// --- tiny Firestore-shaped fake ---------------------------------------------
function makeFakeDb(seed = {}) {
  const data = new Map(Object.entries(seed).map(([col, docs]) => [col, new Map(Object.entries(docs))]));
  const col = (name) => {
    if (!data.has(name)) data.set(name, new Map());
    const docs = data.get(name);
    return {
      doc: (id) => ({
        id,
        get: async () => ({ exists: docs.has(id), data: () => docs.get(id) }),
        set: async (value, opts = {}) => {
          docs.set(id, opts.merge ? { ...(docs.get(id) || {}), ...value } : value);
        },
      }),
      add: async (value) => {
        const id = `auto_${docs.size + 1}`;
        docs.set(id, value);
        return { id };
      },
      where: (field, op, value) => ({
        get: async () => ({
          docs: [...docs.entries()]
            .filter(([, d]) => (op === '==' ? d[field] === value : true))
            .map(([id, d]) => ({ id, data: () => d })),
        }),
      }),
    };
  };
  return { collection: col, _data: data };
}

const sentEmails = [];
const makeFetch = (impls = {}) => async (url, init = {}) => {
  const u = String(url);
  if (u.includes('api.brevo.com')) {
    sentEmails.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ messageId: 'msg_1' }) };
  }
  if (u.includes('oauth2.googleapis.com')) {
    return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
  }
  if (u.includes('fcm.googleapis.com')) {
    const body = JSON.parse(init.body);
    if (impls.fcmFailTokens?.has(body.message.token)) {
      return {
        ok: false,
        status: 404,
        text: async () => JSON.stringify({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ name: 'projects/p/messages/1' }) };
  }
  return { ok: false, status: 404, text: async () => 'not found', json: async () => ({}) };
};

const CONFIG = { apiKey: 'test-key', senderEmail: 'no-reply@seedwelhub.test', senderName: 'Seedwel Hub' };

const SAMPLE_ORDER = {
  id: 'ord-1', orderNumber: 'ORD-000123', buyerId: 'buyer-1', buyerName: 'Mary Phiri',
  buyerPhone: '+260970000001', ownerId: 'seller-1', businessName: 'Copper Shoes',
  items: [{ name: 'School Shoes', quantity: 2, price: 350 }],
  subtotal: 700, deliveryFee: 0, total: 700, currency: 'ZMW',
  status: 'Processing', paymentStatus: 'pending', paymentMethod: 'mobile_money',
};

const USERS = {
  'buyer-1': { email: 'buyer@test.com', name: 'Mary', notificationPrefs: {} },
  'seller-1': { email: 'seller@test.com', name: 'Seller', notificationPrefs: {} },
};

console.log('\nEMAIL TEMPLATE REGISTRY');

await check('registry contains exactly 25 transactional templates', () => {
  assert.equal(Object.keys(EMAIL_TEMPLATES).length, 25);
});

await check('every template builds subject + HTML + text without throwing', () => {
  const ctx = {
    order: SAMPLE_ORDER,
    amountText: 'ZMW 700.00',
    businessName: 'Copper Shoes',
    docNumber: 'INV-000001',
    receiptNumber: 'RCP-000001',
    orderId: 'ord-1',
    dueDate: '2026-01-31',
    validUntil: '2026-02-28',
    customerName: 'Mary',
    itemName: 'School Shoes',
    note: 'Please quote 10 pairs',
    rating: 5,
    comment: 'Great quality',
    productId: 'prod-1',
    senderName: 'Mary',
    preview: 'Hello',
    statusText: 'Under Review',
    message: 'We are looking into it',
    summary: 'A new device signed in',
    when: 'Today',
    accountEmail: 'buyer@test.com',
    reason: 'Screenshot unclear',
    issueLabel: 'Product has not arrived',
    issueNote: 'Two weeks',
  };
  for (const [id, tpl] of Object.entries(EMAIL_TEMPLATES)) {
    const subject = tpl.subject(ctx);
    const body = tpl.body(ctx);
    assert.ok(subject && subject.length > 5, `${id}: subject too short`);
    assert.ok(body.title && body.intro, `${id}: missing title/intro`);
    assert.ok(['orders', 'payments', 'invoices', 'quotations', 'receipts', 'messages', 'business', 'security'].includes(tpl.pref), `${id}: unknown pref`);
  }
});

await check('HTML email output escapes event data (no server-side injection)', async () => {
  sentEmails.length = 0;
  const evil = { ...SAMPLE_ORDER, orderNumber: 'ORD-<script>1', buyerName: '"><img src=x>' };
  const db = makeFakeDb({ users: USERS });
  await sendEventEmail({
    template: 'order-placed-buyer', recipientId: 'buyer-1', dedupeKey: 'xss',
    ctx: { order: evil, amountText: 'ZMW 700.00' },
    db, config: CONFIG, fetchImpl: makeFetch(),
  });
  assert.equal(sentEmails.length, 1);
  const html = sentEmails[0].htmlContent;
  assert.ok(html.includes('&lt;script&gt;'), 'event data must arrive escaped in the HTML');
  assert.ok(!html.includes('<script>'), 'raw script tags must never reach the email body');
  assert.ok(!html.includes('<img src=x>'), 'raw attribute injection must never reach the body');
});

console.log('\nPREFERENCES + IDEMPOTENCY');

await check('a switched-off category suppresses the email', async () => {
  sentEmails.length = 0;
  const db = makeFakeDb({ users: { 'buyer-1': { ...USERS['buyer-1'], notificationPrefs: { orders: false } } } });
  const result = await sendEventEmail({
    template: 'order-placed-buyer', recipientId: 'buyer-1', dedupeKey: 'k1',
    ctx: { order: SAMPLE_ORDER, amountText: 'ZMW 700.00' },
    db, config: CONFIG, fetchImpl: makeFetch(),
  });
  assert.equal(result.skipped, 'preference');
  assert.equal(sentEmails.length, 0);
});

await check('the same event is never sent twice (idempotent delivery)', async () => {
  sentEmails.length = 0;
  const db = makeFakeDb({ users: USERS });
  const args = {
    template: 'order-placed-buyer', recipientId: 'buyer-1', dedupeKey: 'ord-1:placed',
    ctx: { order: SAMPLE_ORDER, amountText: 'ZMW 700.00' },
    db, config: CONFIG, fetchImpl: makeFetch(),
  };
  const first = await sendEventEmail(args);
  const second = await sendEventEmail(args);
  assert.equal(first.ok, true);
  assert.equal(second.skipped, 'duplicate');
  assert.equal(sentEmails.length, 1);
});

await check('order_placed emails the buyer and the seller exactly once each', async () => {
  sentEmails.length = 0;
  const db = makeFakeDb({ users: USERS });
  await sendOrderEmails({ order: SAMPLE_ORDER, event: 'order_placed', db, config: CONFIG, fetchImpl: makeFetch() });
  await sendOrderEmails({ order: SAMPLE_ORDER, event: 'order_placed', db, config: CONFIG, fetchImpl: makeFetch() });
  const recipients = sentEmails.map((e) => e.to.map((t) => t.email).join(',')).sort();
  assert.deepEqual(recipients, ['buyer@test.com', 'seller@test.com']);
  assert.ok(sentEmails.every((e) => e.subject.includes(SAMPLE_ORDER.orderNumber)));
});

console.log('\nNOTIFICATION DISPATCHER');

await check('lifecycle notification triggers the matching order email', async () => {
  sentEmails.length = 0;
  const db = makeFakeDb({ users: USERS, orders: { 'ord-1': SAMPLE_ORDER } });
  const dispatch = createEventDispatcher({ db, config: CONFIG, fetchImpl: makeFetch() });
  await dispatch({
    notification: {
      recipientId: 'buyer-1', title: 'Order dispatched', message: 'On its way',
      type: 'orders', related: { orderId: 'ord-1', event: 'order_dispatched' },
    },
  });
  assert.equal(sentEmails.length, 1);
  assert.equal(sentEmails[0].to.map((t) => t.email).join(','), 'buyer@test.com');
  assert.ok(sentEmails[0].subject.includes('on its way'));
});

await check('message notifications get the message email; generic ones stay push-only', async () => {
  sentEmails.length = 0;
  const db = makeFakeDb({ users: USERS });
  const dispatch = createEventDispatcher({ db, config: CONFIG, fetchImpl: makeFetch() });
  await dispatch({
    notification: {
      id: 'n1', recipientId: 'buyer-1', title: 'New message', message: 'Hello there',
      type: 'messages', related: { senderName: 'Mary' },
    },
  });
  await dispatch({
    notification: {
      id: 'n2', recipientId: 'buyer-1', title: 'Generic', message: 'Something happened',
      type: 'general', related: {},
    },
  });
  assert.equal(sentEmails.length, 1);
  assert.ok(sentEmails[0].subject.includes('New message from Mary'));
  assert.equal(sentEmails[0].to.map((t) => t.email).join(','), 'buyer@test.com');
});

console.log('\nFCM PUSH SENDER');

await check('push is a no-op without service-account credentials', async () => {
  const result = await pushService.sendPush({ token: 't', title: 'x', env: {}, fetchImpl: makeFetch() });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'not-configured');
});

await check('sendPushToUser pushes to active tokens and deactivates dead ones', async () => {
  pushService.resetFcmTokenCache();
  const db = makeFakeDb({
    deviceTokens: {
      device_a: { uid: 'buyer-1', token: 'token-live', active: true },
      device_b: { uid: 'buyer-1', token: 'token-dead', active: true },
      device_c: { uid: 'buyer-1', token: 'token-off', active: false },
    },
  });
  const env = {
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: 'sa@test.com',
      private_key: 'dummy', // crypto sign will be exercised only if key valid — we stub below
      project_id: 'demo',
    }),
  };
  // A dummy PEM will make JWT signing throw — provide a real throwaway RSA key.
  const crypto = await import('node:crypto');
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  env.FIREBASE_SERVICE_ACCOUNT_JSON = JSON.stringify({
    client_email: 'sa@test.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    project_id: 'demo',
  });
  const fetchImpl = makeFetch({ fcmFailTokens: new Set(['token-dead']) });
  const result = await pushService.sendPushToUser(db, 'buyer-1', { title: 'Hi', body: 'There', env, fetchImpl });
  assert.equal(result.sent, 1);
  assert.equal(result.ok, true);
  const dead = db._data.get('deviceTokens').get('device_b');
  assert.equal(dead.active, false, 'dead token must be deactivated');
  const off = db._data.get('deviceTokens').get('device_c');
  assert.equal(off.active, false, 'inactive token untouched but not sent');
});

await check('getFcmAccessToken mints a token from the service account', async () => {
  pushService.resetFcmTokenCache();
  const crypto = await import('node:crypto');
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const env = {
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      client_email: 'sa@test.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
      project_id: 'demo',
    }),
  };
  const token = await pushService.getFcmAccessToken({ env, fetchImpl: makeFetch() });
  assert.equal(token, 'tok');
});

console.log(`\n${passed} assertions passed.`);
