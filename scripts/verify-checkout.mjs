import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// ---- pure checkout policy -------------------------------------------------
const {
  normalizeRequestedLine,
  computeTotals,
  resolveCheckoutItems,
  validateBuyerInfo,
  CheckoutError,
  CHECKOUT_LIMITS,
} = await import('../src/utils/checkoutPolicy.js');

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const NOW = Date.now();

function catalogWith(overrides = {}) {
  return {
    'product:p1': {
      id: 'p1',
      name: 'Coffee Beans 1kg',
      price: 100,
      currency: 'UGX',
      ownerId: 'seller1',
      businessId: 'biz1',
      businessName: 'Bean Shop',
      stock: 5,
      status: 'active',
      availability: 'available',
      ...overrides,
    },
  };
}

console.log('\nCHECKOUT — AUTHORITATIVE PRICING (client totals are never trusted)');

await check('line normalisation reads product/service refs and quantities', () => {
  assert.deepEqual(normalizeRequestedLine({ type: 'product', productId: 'p1', quantity: 2, price: 100 }),
    { refType: 'product', refId: 'p1', quantity: 2, claimedUnitPrice: 100 });
  assert.equal(normalizeRequestedLine({ serviceId: 's1', quantity: 1, type: 'service' }).refType, 'service');
  assert.equal(normalizeRequestedLine({ productId: '', quantity: 0 }), null);
});

await check('totals recompute from unit prices (subtotal + delivery = total)', () => {
  const totals = computeTotals([{ price: 250, quantity: 2 }, { price: 99, quantity: 1 }], 40);
  assert.deepEqual(totals, { subtotal: 599, deliveryFee: 40, total: 639 });
});

await check('server price wins: a claimed price that differs fails the checkout', () => {
  const catalog = catalogWith({ price: 100 });
  assert.throws(
    () => resolveCheckoutItems({
      lines: [{ productId: 'p1', quantity: 1, price: 1 }], // forged "1 UGX"
      catalog,
      promotions: [],
    }),
    (e) => e instanceof CheckoutError && e.code === 'price-changed'
  );
});

await check('claimed price at the real price passes and items carry seller info', () => {
  const { items, totals, currency } = resolveCheckoutItems({
    lines: [{ productId: 'p1', quantity: 2, price: 100 }],
    catalog: catalogWith(),
    promotions: [],
  });
  assert.equal(items[0].price, 100);
  assert.equal(items[0].ownerId, 'seller1');
  assert.equal(totals.total, 200);
  assert.equal(currency, 'UGX');
});

await check('a live promotion re-prices the line (client cannot opt out of the discount)', () => {
  const promotion = {
    id: 'promo1',
    productIds: ['p1'],
    originalPrice: 100,
    type: 'percentage',
    discountPercent: 20,
    startAt: new Date(NOW - 3600_000).toISOString(),
    endAt: new Date(NOW + 3600_000).toISOString(),
  };
  const { items } = resolveCheckoutItems({
    lines: [{ productId: 'p1', quantity: 1, price: 80 }],
    catalog: catalogWith(),
    promotions: [promotion],
    now: NOW,
  });
  assert.equal(items[0].price, 80);
});

await check('an EXPIRED promotion never discounts anything', () => {
  const promotion = {
    id: 'promo1',
    productIds: ['p1'],
    originalPrice: 100,
    type: 'percentage',
    discountPercent: 20,
    startAt: new Date(NOW - 7200_000).toISOString(),
    endAt: new Date(NOW - 3600_000).toISOString(),
  };
  // Claiming the stale discounted price now fails — the only valid price is
  // the full one — and the priced line is 100 again.
  assert.throws(
    () => resolveCheckoutItems({
      lines: [{ productId: 'p1', quantity: 1, price: 80 }],
      catalog: catalogWith(),
      promotions: [promotion],
      now: NOW,
    }),
    (e) => e.code === 'price-changed'
  );
  const { items } = resolveCheckoutItems({
    lines: [{ productId: 'p1', quantity: 1, price: 100 }],
    catalog: catalogWith(),
    promotions: [promotion],
    now: NOW,
  });
  assert.equal(items[0].price, 100);
});

await check('hidden and out-of-stock listings are refused', () => {
  assert.throws(
    () => resolveCheckoutItems({ lines: [{ productId: 'p1', quantity: 1 }], catalog: catalogWith({ status: 'hidden' }), promotions: [] }),
    (e) => e.code === 'item-hidden'
  );
  assert.throws(
    () => resolveCheckoutItems({ lines: [{ productId: 'p1', quantity: 1 }], catalog: catalogWith({ stock: 0 }), promotions: [] }),
    (e) => e.code === 'out-of-stock'
  );
});

await check('quantity above remaining stock is refused (oversell guard)', () => {
  assert.throws(
    () => resolveCheckoutItems({ lines: [{ productId: 'p1', quantity: 6 }], catalog: catalogWith({ stock: 5 }), promotions: [] }),
    (e) => e.code === 'insufficient-stock' && e.available === 5
  );
});

await check('missing catalogue entries and mixed sellers/currencies are refused', () => {
  assert.throws(
    () => resolveCheckoutItems({ lines: [{ productId: 'ghost', quantity: 1 }], catalog: {}, promotions: [] }),
    (e) => e.code === 'item-missing'
  );
  const mixed = catalogWith();
  mixed['product:p2'] = { ...mixed['product:p1'], id: 'p2', ownerId: 'seller2' };
  assert.throws(
    () => resolveCheckoutItems({ lines: [{ productId: 'p1', quantity: 1 }, { productId: 'p2', quantity: 1 }], catalog: mixed, promotions: [] }),
    (e) => e.code === 'mixed-seller'
  );
  const mixedCurrency = catalogWith();
  mixedCurrency['product:p2'] = { ...mixedCurrency['product:p1'], id: 'p2', currency: 'USD' };
  assert.throws(
    () => resolveCheckoutItems({ lines: [{ productId: 'p1', quantity: 1 }, { productId: 'p2', quantity: 1 }], catalog: mixedCurrency, promotions: [] }),
    (e) => e.code === 'mixed-currency'
  );
});

await check('services may price via `rate`, and unpriced services stay valid enquiries', () => {
  const service = {
    'service:s1': { id: 's1', name: 'Plumbing', rate: 500, currency: 'UGX', ownerId: 'seller1', status: 'active' },
  };
  const priced = resolveCheckoutItems({ lines: [{ type: 'service', serviceId: 's1', quantity: 1, price: 500 }], catalog: service, promotions: [] });
  assert.equal(priced.items[0].price, 500);
  const enquiry = {
    'service:s2': { id: 's2', name: 'Consulting', currency: 'UGX', ownerId: 'seller1', status: 'active' },
  };
  const zero = resolveCheckoutItems({ lines: [{ type: 'service', serviceId: 's2', quantity: 1, price: 0 }], catalog: enquiry, promotions: [] });
  assert.equal(zero.items[0].price, 0);
});

await check('buyer info validation bounds every field', () => {
  const ok = validateBuyerInfo({ buyerName: 'Chanda', buyerPhone: '0971', paymentMethod: 'mobile_money', address: 'Kitwe', note: '' });
  assert.equal(ok.buyerName, 'Chanda');
  assert.throws(() => validateBuyerInfo({ buyerName: '', buyerPhone: 'x', paymentMethod: 'm' }), (e) => e.code === 'buyer-name');
  assert.throws(() => validateBuyerInfo({ buyerName: 'A', buyerPhone: '', paymentMethod: 'm' }), (e) => e.code === 'buyer-phone');
  assert.throws(() => validateBuyerInfo({ buyerName: 'A', buyerPhone: '1', paymentMethod: '' }), (e) => e.code === 'payment-method');
  assert.throws(
    () => validateBuyerInfo({ buyerName: 'A', buyerPhone: '1', paymentMethod: 'm', note: 'x'.repeat(CHECKOUT_LIMITS.noteMax + 1) }),
    (e) => e.code === 'note-too-long'
  );
});

const { DEFAULT_PAYMENT_SETTINGS, defaultPaymentSettings, SELLER_PAYMENT_METHOD_TYPES } =
  await import('../src/utils/constants.js');

await check('DEFAULT_PAYMENT_SETTINGS defines the default seller payment method shape', () => {
  assert.ok(DEFAULT_PAYMENT_SETTINGS, 'DEFAULT_PAYMENT_SETTINGS must be defined');
  assert.equal(DEFAULT_PAYMENT_SETTINGS.type, 'bank_transfer');
  assert.ok(
    SELLER_PAYMENT_METHOD_TYPES.some((t) => t.id === DEFAULT_PAYMENT_SETTINGS.type),
    'default type must be a known seller payment method type'
  );
  assert.equal(DEFAULT_PAYMENT_SETTINGS.isActive, true);
  assert.deepEqual(DEFAULT_PAYMENT_SETTINGS.details, {});
  const fresh = defaultPaymentSettings({ details: { bankName: 'X' } });
  assert.equal(fresh.details.bankName, 'X');
  assert.notEqual(fresh.details, DEFAULT_PAYMENT_SETTINGS.details);
});

console.log('\nNOTIFY POLICY — cross-user notifications require a relationship');
const { sanitizeNotificationPayload, canNotifyRecipient, shouldSendEventEmail, NotifyError } =
  await import('../src/utils/notifyPolicy.js');

await check('payload sanitisation bounds strings and whitelists related keys', () => {
  const clean = sanitizeNotificationPayload({
    recipientId: 'u2',
    title: 'New order',
    message: 'You have a new order',
    type: 'orders',
    related: { orderId: 'o1', evil: '<script>', route: '/order/o1' },
  });
  assert.equal(clean.recipientId, 'u2');
  assert.equal(clean.related.orderId, 'o1');
  assert.equal(clean.related.route, '/order/o1');
  assert.equal('evil' in clean.related, false);
  assert.throws(() => sanitizeNotificationPayload({ recipientId: 'u2', title: '', message: 'x', type: 'orders' }), NotifyError);
  assert.throws(() => sanitizeNotificationPayload({ recipientId: 'u2', title: 'x', message: 'x', type: 'not-a-type' }), NotifyError);
});

await check('conversation partners may notify each other; strangers may not', () => {
  const related = { conversationId: 'c1' };
  assert.equal(canNotifyRecipient({ callerUid: 'u1', recipientId: 'u2', related, context: { conversationParticipantIds: ['u1', 'u2'] } }).ok, true);
  assert.equal(canNotifyRecipient({ callerUid: 'u1', recipientId: 'u2', related, context: { conversationParticipantIds: ['u1', 'u3'] } }).ok, false);
  assert.equal(canNotifyRecipient({ callerUid: 'u1', recipientId: 'u2', related: { orderId: 'o1' }, context: {} }).ok, false);
});

await check('order parties and ticket parties are valid notify relationships', () => {
  assert.equal(canNotifyRecipient({
    callerUid: 'buyer1', recipientId: 'seller1', related: { orderId: 'o1' },
    context: { order: { buyerId: 'buyer1', ownerId: 'seller1' } },
  }).ok, true);
  assert.equal(canNotifyRecipient({
    callerUid: 'stranger', recipientId: 'seller1', related: { orderId: 'o1' },
    context: { order: { buyerId: 'buyer1', ownerId: 'seller1' } },
  }).ok, false);
  assert.equal(canNotifyRecipient({
    callerUid: 'buyer1', recipientId: 'seller1', related: { ticketId: 't1' },
    context: { ticket: { uid: 'buyer1', ownerId: 'seller1' } },
  }).ok, true);
});

await check('self-notifications and server-internal dispatch are always allowed', () => {
  assert.equal(canNotifyRecipient({ callerUid: 'u1', recipientId: 'u1', related: {}, context: {} }).ok, true);
  assert.equal(canNotifyRecipient({ callerUid: 'server', recipientId: 'u2', related: { orderId: 'o1' }, context: {}, isServerInternal: false }).ok, false);
  assert.equal(canNotifyRecipient({ callerUid: 'server', recipientId: 'u2', related: { orderId: 'o1' }, context: { isServerInternal: true } }).ok, true);
});

await check('email preference mapping honours Settings categories', () => {
  assert.equal(shouldSendEventEmail({ preferences: {}, type: 'orders' }), true);
  assert.equal(shouldSendEventEmail({ preferences: { orders: false }, type: 'orders' }), false);
  assert.equal(shouldSendEventEmail({ preferences: { messages: false }, type: 'groups' }), false);
  assert.equal(shouldSendEventEmail({ preferences: { receipts: false }, type: 'receipts' }), false);
  assert.equal(shouldSendEventEmail({ preferences: { all: false }, type: 'general' }), false);
});

console.log('\nFIRESTORE RULES — payment privacy, notification abuse, suspended accounts');
const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');

await check('paymentMethods full details are NOT readable by arbitrary signed-in users', () => {
  assert.match(rules, /match \/paymentMethods\/\{id\} \{[\s\S]*?allow read: if isAdmin\(\)[\s\S]*?resource\.data\.ownerId == request\.auth\.uid[\s\S]*?ownsBusiness\(resource\.data\.businessId\);/);
  assert.doesNotMatch(rules, /match \/paymentMethods\/\{id\} \{\s*allow read: if signedIn\(\);/);
});

await check('payment ledger rows are self-owned with a positive amount', () => {
  assert.match(rules, /allow create: if isAdmin\(\)[\s\S]*?request\.resource\.data\.buyerId == request\.auth\.uid[\s\S]*?request\.resource\.data\.amount is number[\s\S]*?request\.resource\.data\.amount > 0/);
});

await check('orders are structurally validated and totals must be self-consistent', () => {
  assert.match(rules, /match \/orders\/\{orderId\} \{[\s\S]*?request\.resource\.data\.total == request\.resource\.data\.subtotal \+ request\.resource\.data\.deliveryFee/);
  assert.match(rules, /request\.resource\.data\.status == 'Order Placed'[\s\S]*?request\.resource\.data\.paymentStatus == 'pending'/);
  assert.match(rules, /items\[0\]\.price <= get\(/);
});

await check('buyers can confirm delivery and report issues, never touch payment fields', () => {
  assert.match(rules, /function buyerOrderUpdate\(orderId\)/);
  assert.match(rules, /confirmDelivery[\s\S]*?request\.resource\.data\.status in \['Delivered', 'Completed'\]/);
  assert.match(rules, /let reportIssue = changed\.hasOnly\(\['issue', 'issueNote', 'updatedAt'\]\)/);
  assert.match(rules, /buyerSubmitsOrderProof\(orderId\) \|\| confirmDelivery \|\| reportIssue/);
});

await check('sellers can manage fulfilment fields with bounded content', () => {
  assert.match(rules, /'trackingNumber', 'courierName', 'deliveryInstructions'/);
  assert.match(rules, /trackingNumber is string[\s\S]*?trackingNumber\.size\(\) <= 120/);
});

await check('cross-user notifications are impossible from the client', () => {
  assert.match(rules, /request\.resource\.data\.recipientId == request\.auth\.uid[\s\S]*?notificationShapeValid\(\)/);
  assert.doesNotMatch(
    rules,
    /allow create: if isAdmin\(\) \|\| signedIn\(\);\s*allow update: if isAdmin\(\) \|\| \(signedIn\(\) && resource\.data\.recipientId/
  );
});

await check('suspended/banned accounts are blocked at the data layer', () => {
  assert.match(rules, /function activeAccount\(\)[\s\S]*?status in \['suspended', 'banned'\]/);
  for (const collection of ['messages', 'orders', 'products', 'reviews', 'conversations']) {
    assert.ok(rules.includes(`match /${collection}/`), `${collection} match missing`);
  }
  assert.match(rules, /match \/messages\/\{id\} \{[\s\S]*?allow create: if activeAccount\(\)/);
  assert.match(rules, /match \/products\/\{productId\} \{[\s\S]*?allow create: if activeAccount\(\)/);
});

await check('proof review supports requesting more information', () => {
  assert.match(rules, /resource\.data\.status in \['submitted', 'under_review', 'more_info'\]/);
  assert.match(rules, /request\.resource\.data\.status in \['under_review', 'confirmed', 'rejected', 'more_info'\]/);
});

await check('platform payment channels separate public labels from private accounts', () => {
  assert.match(rules, /match \/paymentChannels\/\{id\} \{\s*allow read: if signedIn\(\);[\s\S]*?allow create, update, delete: if isAdmin\(\);/);
  assert.match(rules, /match \/paymentChannelAccounts\/\{id\} \{\s*allow read: if isAdmin\(\);/);
});

await check('server-only operational collections are not client-writable', () => {
  assert.match(rules, /match \/rateLimits\/\{id\} \{\s*allow read: if isAdmin\(\);\s*\}/);
  assert.match(rules, /match \/emailLog\/\{id\} \{\s*allow read: if isAdmin\(\);\s*\}/);
});

await check('reports: reporter sees own status, admins run the investigation', () => {
  assert.match(rules, /match \/reports\/\{id\} \{[\s\S]*?resource\.data\.reporterId == request\.auth\.uid/);
  assert.match(rules, /affectedKeys\(\)\.hasOnly\(\['evidence', 'updatedAt'\]\)/);
});

console.log(`\n${passed} assertions passed.`);
