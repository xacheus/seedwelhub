import assert from 'node:assert/strict';
import { resetStore, store, doc, setDoc } from './firestore-mock.mjs';

// ---------------------------------------------------------------------------
// Marketplace messaging upgrade — runs the REAL service layer against the
// in-memory Firestore.
//
//   U1 — product-scoped conversations: no duplicates for the same listing,
//        separate threads for different listings, legacy threads reused
//   U2 — unread counts maintained on send and cleared on read
//   U3 — archive / "delete for me" (per-user, restored by a new message)
//   U4 — block + participant authorisation enforced in the service, not only UI
//   U5 — inbox search and the pure helpers the UI depends on
// ---------------------------------------------------------------------------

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

const U = await import('../src/utils/chat.js');
const { generateConversationId } = await import('../src/utils/ids.js');
const {
  findOrCreateConversation,
  getConversation,
  sendMessage,
  markConversationRead,
  archiveConversation,
  deleteConversationForUser,
  setConversationBlocked,
} = await import('../src/services/messageService.js');

const BUYER = 'buyer_1';
const SELLER = 'seller_1';
const INTRUDER = 'intruder_9';

const PAIR = [BUYER, SELLER].sort().join('_');
const COFFEE = {
  id: 'prod_coffee',
  type: 'product',
  name: 'Robusta Coffee 1kg',
  price: 45000,
  currency: 'UGX',
  image: 'https://cdn.example/coffee.jpg',
};
const ARABICA = { id: 'prod_arabica', name: 'Arabica 500g', price: 30000, currency: 'UGX' };

const convo = (id) => store.get('conversations').get(id);

console.log('\nPRODUCT-SCOPED CONVERSATIONS');

await check('a product enquiry creates a thread scoped to that listing', async () => {
  resetStore();
  const conversation = await findOrCreateConversation(BUYER, SELLER, {
    product: COFFEE,
    meta: { [`displayName_${SELLER}`]: 'Chanda Coffee' },
  });

  assert.equal(conversation.id, `${PAIR}_prod_coffee`);
  assert.equal(conversation.sharedProductId, 'prod_coffee');
  assert.equal(conversation.context.type, 'product');
  assert.equal(conversation.context.name, 'Robusta Coffee 1kg');
  assert.equal(conversation.context.price, 45000);
  assert.equal(conversation.context.currency, 'UGX');
  assert.equal(conversation.context.image, 'https://cdn.example/coffee.jpg');
  assert.deepEqual(conversation.participantIds, [BUYER, SELLER]);
});

await check('messaging the same seller about the same product never duplicates', async () => {
  const again = await findOrCreateConversation(BUYER, SELLER, { product: COFFEE });
  assert.equal(again.id, `${PAIR}_prod_coffee`);
  assert.equal(store.get('conversations').size, 1);
});

await check('a second product gets its own conversation (enquiries are not mixed)', async () => {
  const other = await findOrCreateConversation(BUYER, SELLER, { product: ARABICA });
  assert.equal(other.id, `${PAIR}_prod_arabica`);
  assert.notEqual(other.id, `${PAIR}_prod_coffee`);
  assert.equal(store.get('conversations').size, 2);
  assert.equal(other.context.name, 'Arabica 500g');
});

await check('a plain (non-marketplace) conversation still uses the pair id', async () => {
  resetStore();
  const plain = await findOrCreateConversation(BUYER, SELLER);
  assert.equal(plain.id, generateConversationId(BUYER, SELLER));
  const again = await findOrCreateConversation(BUYER, SELLER);
  assert.equal(again.id, plain.id);
  assert.equal(store.get('conversations').size, 1);
});

await check('a conversation created before scoping is reused, not orphaned', async () => {
  resetStore();
  const legacyId = generateConversationId(BUYER, SELLER);
  await setDoc(doc(null, 'conversations', legacyId), {
    conversationId: legacyId,
    participantIds: [BUYER, SELLER],
    sharedProductId: 'prod_legacy',
    lastMessage: 'Old thread',
  });

  const reused = await findOrCreateConversation(BUYER, SELLER, { product: { id: 'prod_legacy' } });
  assert.equal(reused.id, legacyId);
  assert.equal(store.get('conversations').size, 1);

  // A different listing must not hijack that legacy thread.
  const fresh = await findOrCreateConversation(BUYER, SELLER, { product: { id: 'prod_new' } });
  assert.equal(fresh.id, `${legacyId}_prod_new`);
  assert.equal(store.get('conversations').size, 2);
});

await check('conversation ids sanitise the context suffix', () => {
  const id = generateConversationId(BUYER, SELLER, 'prod/../weird id');
  assert.doesNotMatch(id, /\//);
  assert.ok(id.startsWith(PAIR));
});

console.log('\nUNREAD COUNTS');

await check('each send increments only the recipient’s counter', async () => {
  resetStore();
  const conversation = await findOrCreateConversation(BUYER, SELLER, { product: COFFEE });

  await sendMessage({ conversationId: conversation.id, senderId: BUYER, text: 'Is this in stock?' });
  let current = await getConversation(conversation.id);
  assert.equal(current.unreadCounts[SELLER], 1);
  assert.equal(current.unreadCounts[BUYER], 0);

  await sendMessage({ conversationId: conversation.id, senderId: BUYER, text: 'And the price?' });
  current = await getConversation(conversation.id);
  assert.equal(current.unreadCounts[SELLER], 2);
  assert.equal(U.conversationUnreadCount(current, SELLER), 2);
  assert.equal(current.lastMessage, 'And the price?');
});

await check('opening the thread clears that user’s counter only', async () => {
  const conversationId = `${PAIR}_prod_coffee`;
  await markConversationRead(conversationId, SELLER);
  const current = await getConversation(conversationId);
  assert.equal(current.unreadCounts[SELLER], 0);
  assert.ok(current.lastReadBy[SELLER]);
  assert.equal(U.conversationUnreadCount(current, SELLER), 0);
});

await check('older rows without counters fall back to the timestamp rule', () => {
  const legacy = {
    participantIds: [BUYER, SELLER],
    lastMessage: 'hi',
    lastMessageAt: Date.now(),
    lastReadBy: { [BUYER]: 0 },
  };
  assert.equal(U.conversationUnreadCount(legacy, BUYER), 1);
  assert.equal(U.conversationUnreadCount(legacy, SELLER), 1);
  assert.equal(U.totalUnreadCount([legacy, { unreadCounts: { [BUYER]: 4 } }], BUYER), 5);
});

console.log('\nARCHIVE & DELETE FOR ME');

await check('archiving moves a thread to the archived view for that user only', async () => {
  resetStore();
  const conversation = await findOrCreateConversation(BUYER, SELLER, { product: COFFEE });
  await archiveConversation(conversation.id, BUYER, true);
  const archived = await getConversation(conversation.id);

  assert.equal(U.conversationArchived(archived, BUYER), true);
  assert.equal(U.filterConversations([archived], { uid: BUYER }).length, 0);
  assert.equal(U.filterConversations([archived], { uid: BUYER, archived: true }).length, 1);
  // The other participant still sees it in their inbox.
  assert.equal(U.filterConversations([archived], { uid: SELLER }).length, 1);

  await archiveConversation(conversation.id, BUYER, false);
  const restored = await getConversation(conversation.id);
  assert.equal(U.conversationArchived(restored, BUYER), false);
});

await check('deleting removes the thread from my view only', async () => {
  resetStore();
  const conversation = await findOrCreateConversation(BUYER, SELLER, { product: COFFEE });
  await sendMessage({ conversationId: conversation.id, senderId: BUYER, text: 'Hello' });
  await deleteConversationForUser(conversation.id, BUYER);

  const removed = await getConversation(conversation.id);
  assert.equal(U.conversationHidden(removed, BUYER), true);
  assert.equal(U.filterConversations([removed], { uid: BUYER }).length, 0);
  assert.equal(U.filterConversations([removed], { uid: SELLER }).length, 1);
});

await check('a new incoming message restores a deleted thread and counts as unread', async () => {
  const conversationId = `${PAIR}_prod_coffee`;
  await sendMessage({ conversationId, senderId: SELLER, text: 'Yes, plenty in stock.' });

  const restored = await getConversation(conversationId);
  assert.equal(restored.deletedFor?.[BUYER], undefined);
  assert.equal(U.conversationHidden(restored, BUYER), false);
  assert.equal(U.filterConversations([restored], { uid: BUYER }).length, 1);
  assert.equal(U.conversationUnreadCount(restored, BUYER), 1);
});

console.log('\nAUTHORISATION & BLOCKING');

await check('a blocked conversation refuses sends from either side', async () => {
  resetStore();
  const conversation = await findOrCreateConversation(BUYER, SELLER, { product: COFFEE });

  await setConversationBlocked(conversation.id, SELLER, true);
  const loaded = await getConversation(conversation.id);

  await assert.rejects(
    () => sendMessage({ conversationId: conversation.id, senderId: BUYER, text: 'hello?' }),
    (error) => error.code === 'conversation/blocked'
  );
  await assert.rejects(
    () =>
      sendMessage({
        conversationId: conversation.id,
        senderId: SELLER,
        text: 'blocked by me',
        conversation: loaded,
      }),
    (error) => error.code === 'conversation/blocked'
  );

  await setConversationBlocked(conversation.id, SELLER, false);
  await sendMessage({ conversationId: conversation.id, senderId: BUYER, text: 'back again' });
});

await check('an outsider cannot write into a conversation', async () => {
  const conversationId = `${PAIR}_prod_coffee`;
  await assert.rejects(
    () => sendMessage({ conversationId, senderId: INTRUDER, text: 'spam' }),
    (error) => error.code === 'conversation/forbidden'
  );
});

await check('a missing conversation reports not-found instead of creating one', async () => {
  await assert.rejects(
    () => sendMessage({ conversationId: 'does_not_exist', senderId: BUYER, text: 'hi' }),
    (error) => error.code === 'conversation/not-found'
  );
});

console.log('\nINBOX SEARCH & CONTEXT');

await check('search matches the person, the last message and the listing', async () => {
  resetStore();
  const coffee = await findOrCreateConversation(BUYER, SELLER, {
    product: COFFEE,
    meta: { [`displayName_${SELLER}`]: 'Chanda Coffee' },
  });
  await sendMessage({ conversationId: coffee.id, senderId: SELLER, text: 'Delivery to Kitwe is free' });
  const arabica = await findOrCreateConversation(BUYER, SELLER, {
    product: ARABICA,
    meta: { [`displayName_${SELLER}`]: 'Chanda Coffee' },
  });

  const rows = [await getConversation(coffee.id), await getConversation(arabica.id)];

  assert.equal(U.filterConversations(rows, { uid: BUYER, query: 'kitwe' }).length, 1);
  assert.equal(U.filterConversations(rows, { uid: BUYER, query: 'robusta' }).length, 1);
  assert.equal(U.filterConversations(rows, { uid: BUYER, query: 'chanda' }).length, 2);
  assert.equal(U.filterConversations(rows, { uid: BUYER, query: 'nomatch' }).length, 0);
  assert.equal(U.filterConversations(rows, { uid: BUYER }).length, 2);
});

await check('context resolves for new and pre-upgrade conversation shapes', () => {
  const modern = U.conversationContext({
    context: { type: 'product', id: 'p1', name: 'Coffee', price: 10, currency: 'USD', image: 'x' },
  });
  assert.deepEqual(modern, { type: 'product', id: 'p1', name: 'Coffee', price: 10, currency: 'USD', image: 'x' });

  const legacy = U.conversationContext({ sharedProductId: 'p2' });
  assert.equal(legacy.id, 'p2');
  assert.equal(legacy.name, '');

  assert.equal(U.conversationContext({}), null);
});

console.log('\nATTACHMENT SAFETY');

const { validateDocumentFile } = await import('../src/utils/attachments.js');
const { isImageFile } = await import('../src/cloudinary/upload.js');
const fileOf = (name, size = 1024, type = '') => ({ name, size, type });

await check('PDFs and office/business documents are accepted', () => {
  assert.equal(validateDocumentFile(fileOf('quotation.pdf', 500_000, 'application/pdf')), 'raw');
  assert.equal(
    validateDocumentFile(fileOf('invoice.docx', 40_000, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')),
    'raw'
  );
  assert.equal(validateDocumentFile(fileOf('prices.xlsx', 20_000)), 'raw');
  assert.equal(validateDocumentFile(fileOf('notes.csv', 2_000, 'text/csv')), 'raw');
});

await check('executable or active content is refused before upload', () => {
  for (const name of ['setup.exe', 'payload.js', 'page.html', 'icon.svg', 'run.sh', 'app.apk', 'macro.vbs']) {
    assert.throws(() => validateDocumentFile(fileOf(name)), /cannot be shared/i, `${name} must be refused`);
  }
});

await check('documents are size-capped', () => {
  assert.throws(() => validateDocumentFile(fileOf('big.pdf', 16 * 1024 * 1024, 'application/pdf')), /15 MB/);
  assert.equal(validateDocumentFile(fileOf('ok.pdf', 15 * 1024 * 1024, 'application/pdf')), 'raw');
});

await check('unknown binaries are rejected, images stay images', () => {
  assert.throws(() => validateDocumentFile(fileOf('blob.bin')), /Only PDF/);
  assert.equal(isImageFile(fileOf('photo.jpg', 1000, 'image/jpeg')), true);
});

console.log(`\n${passed} messaging-upgrade checks passed.`);
