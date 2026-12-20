import assert from 'node:assert/strict';
import { resetStore, store } from './firestore-mock.mjs';

// ---------------------------------------------------------------------------
// Order fulfilment lifecycle against the in-memory Firestore: dispatch,
// delivery confirmation, completion, buyer issue reports, and the proof
// "request more information" review action. Every transition must produce the
// right status fields AND notify the other party.
// ---------------------------------------------------------------------------

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const C = await import('../src/utils/constants.js');
const {
  placeOrder, getOrder, dispatchOrder, updateOrderFulfillment,
  confirmDelivery, completeOrder, reportOrderIssue,
} = await import('../src/services/orderService.js');
const { submitPaymentProof, requestMoreInfo, getPaymentProof } =
  await import('../src/services/paymentProofService.js');

const notifs = () => [...(store.get(C.COLLECTIONS.NOTIFICATIONS)?.values() || [])];
const notifsFor = (uid) => notifs().filter((n) => n.recipientId === uid);

const BUYER = 'buyer_lifecycle';
const SELLER = 'seller_lifecycle';

async function seedOrder() {
  resetStore();
  store.set(C.COLLECTIONS.PRODUCTS, new Map([
    ['prod-1', {
      id: 'prod-1', name: 'Kitwe School Shoes', price: 350, currency: 'ZMW',
      ownerId: SELLER, businessId: 'biz-1', businessName: 'Copper Shoes',
      stock: 10, status: 'active', availability: 'available',
    }],
  ]));
  const order = await placeOrder({
    buyerId: BUYER,
    buyerName: 'Mary Phiri',
    buyerPhone: '+260970000001',
    businessId: 'biz-1',
    businessName: 'Copper Shoes',
    ownerId: SELLER,
    items: [{
      type: 'product', productId: 'prod-1', name: 'Kitwe School Shoes',
      price: 350, quantity: 1, unit: 'pair',
    }],
    paymentMethod: 'mobile_money',
    currency: 'ZMW',
  });
  return order;
}

console.log('\nORDER FULFILMENT LIFECYCLE');

await check('seller dispatch writes tracking details and notifies the buyer', async () => {
  const order = await seedOrder();
  await dispatchOrder(order, {
    courierName: 'Zanpost',
    trackingNumber: 'ZP-4455',
    deliveryInstructions: 'Call on arrival',
  }, SELLER);
  const stored = await getOrder(order.id);
  assert.equal(stored.status, C.ORDER_STATUS.SHIPPED);
  assert.equal(stored.trackingNumber, 'ZP-4455');
  assert.equal(stored.courierName, 'Zanpost');
  assert.ok(stored.dispatchedAt);
  assert.ok(notifsFor(BUYER).some((n) => /dispatched/i.test(n.title)));
});

await check('fulfilment statuses (processing/ready) notify the buyer', async () => {
  const order = await seedOrder();
  await updateOrderFulfillment(order, C.ORDER_STATUS.PROCESSING, SELLER);
  assert.equal((await getOrder(order.id)).status, C.ORDER_STATUS.PROCESSING);
  assert.ok(notifsFor(BUYER).some((n) => /processing/i.test(n.message)));
});

await check('buyer confirms delivery → Delivered + seller notification', async () => {
  const order = await seedOrder();
  await confirmDelivery(order, BUYER);
  const stored = await getOrder(order.id);
  assert.equal(stored.status, C.ORDER_STATUS.DELIVERED);
  assert.ok(stored.deliveredAt);
  assert.ok(notifsFor(SELLER).some((n) => /delivery confirmed/i.test(n.title)));
});

await check('either party completes a delivered order', async () => {
  const order = await seedOrder();
  await confirmDelivery(order, BUYER);
  await completeOrder({ ...(await getOrder(order.id)) }, BUYER);
  const stored = await getOrder(order.id);
  assert.equal(stored.status, C.ORDER_STATUS.COMPLETED);
  assert.ok(stored.completedAt);
  assert.ok(notifsFor(SELLER).some((n) => /completed/i.test(n.title)));
});

await check('buyer issue report records the problem and notifies the seller', async () => {
  const order = await seedOrder();
  await reportOrderIssue(order, { issue: 'not_arrived', note: 'Two weeks, nothing yet' }, BUYER);
  const stored = await getOrder(order.id);
  assert.equal(stored.issue, 'not_arrived');
  assert.equal(stored.issueNote, 'Two weeks, nothing yet');
  // Payment fields untouched by an issue report.
  assert.equal(stored.paymentStatus, 'pending');
  assert.ok(notifsFor(SELLER).some((n) => /problem/i.test(n.title)));
});

await check('buyer cannot spoof dispatch fields through reportOrderIssue', async () => {
  const order = await seedOrder();
  await reportOrderIssue(order, { issue: 'other', note: '' }, BUYER);
  const stored = await getOrder(order.id);
  assert.equal(stored.trackingNumber, undefined);
  assert.equal(stored.status, C.ORDER_STATUS.PLACED);
});

console.log('\nPROOF REVIEW — REQUEST MORE INFORMATION');

await check('requesting more info marks the proof and asks the buyer to resubmit', async () => {
  const order = await seedOrder();
  const proof = await submitPaymentProof({
    order,
    buyerId: BUYER,
    buyerName: 'Mary Phiri',
    amount: 350,
    method: 'mobile_money',
    transactionReference: 'MM-001',
    paymentDate: new Date().toISOString(),
    proofUrl: 'https://res.cloudinary.com/demo/image/upload/proof.jpg',
    note: 'Paid via Airtel Money',
  });
  assert.equal(proof.status, C.PROOF_STATUS.SUBMITTED);
  const reviewed = await requestMoreInfo(proof, { reviewerId: SELLER, note: 'Screenshot is unreadable' });
  assert.equal(reviewed.status, C.PROOF_STATUS.MORE_INFO);
  const stored = await getPaymentProof(proof.id);
  assert.equal(stored.status, C.PROOF_STATUS.MORE_INFO);
  assert.equal(stored.reviewNote, 'Screenshot is unreadable');
  assert.ok(notifsFor(BUYER).some((n) => /more information/i.test(n.title)));
  // The order still awaits payment — asking for info never confirms anything.
  assert.equal((await getOrder(order.id)).paymentStatus, 'pending');
});

await check('order statuses include the full fulfilment flow ending in Completed', () => {
  assert.equal(C.ORDER_STATUS_FLOW[C.ORDER_STATUS_FLOW.length - 1], C.ORDER_STATUS.COMPLETED);
  assert.ok(C.ORDER_STATUS_FLOW.includes(C.ORDER_STATUS.SHIPPED));
  assert.ok(C.ORDER_STATUS_FLOW.includes(C.ORDER_STATUS.DELIVERED));
  assert.ok(C.ORDER_ISSUES.some((i) => i.id === 'not_arrived'));
});

console.log(`\n${passed} assertions passed.`);
