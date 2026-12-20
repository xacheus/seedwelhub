import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
const { getPaymentInstructionsForBuyer } = await import('../src/services/sellerPaymentService.js');

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

console.log('\nPAYMENT DETAIL DISCLOSURE (must not leak seller bank details)');

await check('no businessId → nothing disclosed', async () => {
  assert.deepEqual(await getPaymentInstructionsForBuyer({ businessId: null, buyerId: 'u1' }), []);
});
await check('no buyerId → nothing disclosed', async () => {
  assert.deepEqual(await getPaymentInstructionsForBuyer({ businessId: 'b1', buyerId: null }), []);
});
await check('no order and no invoice → nothing disclosed', async () => {
  assert.deepEqual(await getPaymentInstructionsForBuyer({ businessId: 'b1', buyerId: 'u1' }), []);
});
await check("another buyer's order → nothing disclosed", async () => {
  const order = { buyerId: 'SOMEONE_ELSE', businessId: 'b1' };
  assert.deepEqual(await getPaymentInstructionsForBuyer({ businessId: 'b1', buyerId: 'u1', order }), []);
});
await check("order for a DIFFERENT business → nothing disclosed", async () => {
  const order = { buyerId: 'u1', businessId: 'OTHER_BIZ' };
  assert.deepEqual(await getPaymentInstructionsForBuyer({ businessId: 'b1', buyerId: 'u1', order }), []);
});
await check("another buyer's invoice → nothing disclosed", async () => {
  const invoice = { customerId: 'SOMEONE_ELSE', businessId: 'b1' };
  assert.deepEqual(await getPaymentInstructionsForBuyer({ businessId: 'b1', buyerId: 'u1', invoice }), []);
});
await check('invoice for a different business → nothing disclosed', async () => {
  const invoice = { customerId: 'u1', businessId: 'OTHER' };
  assert.deepEqual(await getPaymentInstructionsForBuyer({ businessId: 'b1', buyerId: 'u1', invoice }), []);
});

console.log('\nDOCUMENT NUMBER FORMAT');
const { formatDocumentNumber, fallbackSequence } = await import('../src/utils/ids.js');
const { DOCUMENT_PREFIXES, DOCUMENT_TYPES } = await import('../src/utils/constants.js');

await check('receipt number matches SH-RCP-000001', () => {
  assert.equal(formatDocumentNumber(DOCUMENT_PREFIXES[DOCUMENT_TYPES.RECEIPT], 1), 'SH-RCP-000001');
});
await check('invoice number matches SH-INV-000042', () => {
  assert.equal(formatDocumentNumber(DOCUMENT_PREFIXES[DOCUMENT_TYPES.INVOICE], 42), 'SH-INV-000042');
});
await check('quotation prefix is SH-QUO', () => {
  assert.match(formatDocumentNumber(DOCUMENT_PREFIXES[DOCUMENT_TYPES.QUOTATION], 7), /^SH-QUO-0000?07$/);
});
await check('all five document types have distinct prefixes', () => {
  const prefixes = Object.values(DOCUMENT_PREFIXES);
  assert.equal(new Set(prefixes).size, prefixes.length);
  assert.equal(prefixes.length, 5);
});
await check('six-digit zero padding holds past 1000', () => {
  assert.equal(formatDocumentNumber('SH-RCP', 1234), 'SH-RCP-001234');
});
await check('fallback sequence is numeric and non-zero', () => {
  const seq = fallbackSequence();
  assert.equal(typeof seq, 'number');
  assert.ok(seq > 0);
});

console.log('\nINVOICE / QUOTATION / PROOF STATUS MODELS');
const C = await import('../src/utils/constants.js');
await check('invoice flow covers the full lifecycle', () => {
  ['draft','sent','viewed','partially_paid','paid','overdue','cancelled']
    .forEach(s => assert.ok(Object.values(C.INVOICE_STATUS).includes(s), `${s} missing`));
});
await check('every invoice status has a label', () => {
  Object.values(C.INVOICE_STATUS).forEach(s =>
    assert.ok(C.INVOICE_STATUS_LABELS[s], `no label for ${s}`));
});
await check('quotation workflow statuses present', () => {
  ['requested','clarification','declined','draft','sent','viewed','accepted','rejected']
    .forEach(s => assert.ok(Object.values(C.QUOTATION_STATUS).includes(s), `${s} missing`));
});
await check('proof statuses require review before confirmation', () => {
  assert.ok(C.PROOF_STATUS.SUBMITTED);
  assert.ok(C.PROOF_STATUS.CONFIRMED);
  assert.ok(C.PROOF_STATUS.REJECTED);
  assert.notEqual(C.PROOF_STATUS.SUBMITTED, C.PROOF_STATUS.CONFIRMED);
});
await check('risk lifecycle is Normal→Flagged→Review→Restricted→Suspended', () => {
  assert.deepEqual(C.RISK_STATUS_FLOW,
    ['normal','flagged','under_review','restricted','suspended']);
});
await check('seller payment types declare required fields', () => {
  const bank = C.sellerPaymentMethodType('bank_transfer');
  assert.ok(bank.fields.some(f => f.id === 'accountNumber' && f.required));
  const momo = C.sellerPaymentMethodType('mobile_money');
  assert.ok(momo.fields.some(f => f.id === 'phoneNumber' && f.required));
});

console.log('\nANDROID RESOURCE INTEGRITY');
await check('Android values XML has no duplicate color resource names', async () => {
  const valuesDir = new URL('../android/app/src/main/res/values/', import.meta.url);
  const files = (await readdir(valuesDir)).filter((file) => file.endsWith('.xml'));
  const definitions = new Map();
  for (const file of files) {
    const xml = await readFile(new URL(file, valuesDir), 'utf8');
    for (const [, name] of xml.matchAll(/<color\b[^>]*\bname="([^"]+)"/g)) {
      definitions.set(name, [...(definitions.get(name) || []), file]);
    }
  }
  const duplicates = [...definitions.entries()].filter(([, sources]) => sources.length > 1);
  assert.deepEqual(duplicates, [], `Duplicate Android colors: ${JSON.stringify(duplicates)}`);
  assert.deepEqual(definitions.get('ic_launcher_background')?.length, 1);
});

const rules = await readFile(new URL('../firestore.rules', import.meta.url), 'utf8');
console.log('\nFIRESTORE ORDER PAYMENT REVIEW RULES');
await check('buyers can only mark an order payment submitted when a matching proof exists', () => {
  assert.match(rules, /function buyerSubmitsOrderProof\(orderId\)[\s\S]*?get\(proofPath\)\.data\.orderId == orderId[\s\S]*?get\(proofPath\)\.data\.status == 'submitted'/);
  // The buyer branch of order updates is gated on the proof helper (or the
  // bounded delivery/issue actions) — never on the buyer id alone.
  assert.match(rules, /function buyerOrderUpdate\(orderId\)[\s\S]*?buyerSubmitsOrderProof\(orderId\) \|\| confirmDelivery \|\| reportIssue/);
  assert.match(rules, /request\.auth\.uid == resource\.data\.buyerId\s*&& buyerOrderUpdate\(orderId\)/);
});
await check('seller/admin order payment status requires matching reviewed proof', () => {
  assert.match(rules, /function orderProofHasStatus\(orderId, proofId, expectedStatus\)[\s\S]*?getAfter\(proofPath\)\.data\.status == expectedStatus/);
  assert.match(rules, /request\.resource\.data\.paymentStatus in \['confirmed', 'rejected'\][\s\S]*?orderProofHasStatus\(orderId, proofId, request\.resource\.data\.paymentStatus\)/);
  assert.doesNotMatch(rules, /match \/orders\/\{orderId\} \{[\s\S]*?allow update: if isAdmin\(\)\s*\|\|\s*\(signedIn\(\) && request\.auth\.uid == resource\.data\.buyerId\)/);
});
await check('reviewers can only make a bounded payment-proof status decision', () => {
  assert.match(rules, /function reviewerProofUpdate\(\)[\s\S]*?changed\.hasOnly\(\['status', 'reviewedBy', 'reviewedAt', 'reviewNote', 'updatedAt'\]\)[\s\S]*?request\.resource\.data\.status in \['under_review', 'confirmed', 'rejected', 'more_info'\]/);
});
console.log('\nFIRESTORE MESSAGE AND GROUP PRIVACY RULES');
await check('message reads require a conversation/group participant or admin', () => {
  assert.match(rules, /match \/messages\/\{id\} \{[\s\S]*?allow read: if isAdmin\(\) \|\| canAccessMessage\(resource\.data\);/);
  assert.doesNotMatch(rules, /match \/messages\/\{id\} \{\s*allow read: if isAdmin\(\) \|\| signedIn\(\);/);
});
await check('message creation and update stay participant scoped', () => {
  assert.match(rules, /allow create: if signedIn\(\)[\s\S]*?canAccessMessage\(request\.resource\.data\);/);
  assert.match(rules, /allow update: if isAdmin\(\)[\s\S]*?updateOwnMessageReceipt\(resource\.data\)/);
  assert.match(rules, /hideMessageForSelf\(resource\.data\)/);
  assert.match(rules, /function senderMessageUpdate\(message\)[\s\S]*?changed\.hasOnly\(\['text', 'edited', 'editedAt'\]\)/);
  assert.match(rules, /!message\.keys\(\)\.hasAny\(\['groupId'\]\)/);
});
await check('conversation participants cannot change the participant list', () => {
  assert.match(rules, /request\.resource\.data\.participantIds == resource\.data\.participantIds/);
  assert.match(rules, /&& safeConversationUpdate\(\)/);
  assert.doesNotMatch(rules, /allow update: if signedIn\(\) && request\.auth\.uid in resource\.data\.participantIds;/);
});
await check('private groups are not readable to arbitrary signed-in users', () => {
  assert.match(rules, /match \/groups\/\{id\} \{\s*allow read: if resource\.data\.visibility == 'public' \|\| isAdmin\(\) \|\| isGroupParticipant\(id\);/);
});
await check('ordinary group updates require membership', () => {
  assert.match(rules, /allow update: if isAdmin\(\)[\s\S]*?isGroupAdmin\(id\)[\s\S]*?isGroupParticipant\(id\) && communalGroupUpdate\(\)/);
  assert.match(rules, /canChangeOwnGroupMembership\(\);/);
  assert.match(rules, /request\.resource\.data\.uid == resource\.data\.uid[\s\S]*?request\.resource\.data\.groupId == resource\.data\.groupId[\s\S]*?affectedKeys\(\)\.hasOnly\(\['status', 'muted'\]\)/);
  assert.match(rules, /request\.resource\.data\.role == 'member'[\s\S]*?request\.resource\.data\.status == 'active'/);
});

console.log(`\n${passed} assertions passed.`);
