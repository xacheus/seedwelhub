import assert from 'node:assert/strict';
import { resetStore, store } from './firestore-mock.mjs';

// ---------------------------------------------------------------------------
// Marketplace context cards in chat + bounded message feed + pagination.
// Runs the real messageService against the in-memory Firestore.
// ---------------------------------------------------------------------------

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const chat = await import('../src/utils/chat.js');
const {
  findOrCreateConversation,
  sendContextCard,
  sendMessage,
  getMessages,
  getOlderMessages,
  watchMessages,
} = await import('../src/services/messageService.js');

console.log('\nCONTEXT CARDS');

await check('context helpers map kinds to routes and labels', () => {
  assert.equal(chat.contextHref({ kind: 'product', id: 'p1' }), '/products/p1');
  assert.equal(chat.contextHref({ kind: 'order', id: 'o1' }), '/orders/o1');
  assert.equal(chat.contextHref({ kind: 'quotation', id: 'q1' }), '/documents/quotations');
  assert.equal(chat.contextLabel({ kind: 'order' }), 'Order');
  assert.equal(chat.MESSAGE_TYPES.CONTEXT, 'context');
});

await check('context message preview names the card', () => {
  const preview = chat.messagePreview({
    type: 'context',
    context: { kind: 'order', id: 'o1', name: 'Order ORD-000001' },
  });
  assert.ok(preview.includes('Order'));
  assert.ok(preview.includes('ORD-000001'));
});

await check('sendContextCard writes a sanitised, whitelisted context payload', async () => {
  resetStore();
  const thread = await findOrCreateConversation('buyer_c', 'seller_c', {
    product: { id: 'prod_9', name: 'Coffee', price: 50, currency: 'ZMW' },
  });
  const message = await sendContextCard({
    conversationId: thread.id,
    senderId: 'buyer_c',
    context: {
      kind: 'order', // whitelisted
      id: 'o-1',
      name: 'Order ORD-000042',
      price: 250,
      currency: 'ZMW',
      status: 'Processing',
      detail: '2 items',
      evil: '<script>', // must be dropped
    },
  });
  assert.equal(message.type, 'context');
  assert.equal(message.context.kind, 'order');
  assert.equal(message.context.id, 'o-1');
  assert.equal(message.context.price, 250);
  assert.equal('evil' in message.context, false, 'unknown fields must be dropped');
});

await check('sendContextCard rejects unknown kinds (falls back to product)', async () => {
  resetStore();
  const thread = await findOrCreateConversation('a', 'b');
  const message = await sendContextCard({
    conversationId: thread.id,
    senderId: 'a',
    context: { kind: 'malware', id: 'x', name: 'x' },
  });
  assert.equal(message.context.kind, 'product');
});

console.log('\nBOUNDED FEED + PAGINATION');

await check('getOlderMessages returns only the window before the anchor', async () => {
  resetStore();
  const thread = await findOrCreateConversation('u1', 'u2');
  for (let i = 0; i < 120; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await sendMessage({
      conversationId: thread.id,
      senderId: 'u1',
      text: `msg ${i}`,
      conversation: thread,
    });
  }
  const all = await getMessages(thread.id, 200);
  assert.equal(all.length, 120);
  const window1 = await getOlderMessages(thread.id, all[100], 50);
  assert.equal(window1.length, 50);
  assert.equal(window1[window1.length - 1].text, 'msg 99', 'window ends just before the anchor');
  assert.equal(window1[0].text, 'msg 50');
  const window2 = await getOlderMessages(thread.id, window1[0], 50);
  assert.equal(window2.length, 50);
  assert.equal(window2[0].text, 'msg 0');
  const none = await getOlderMessages(thread.id, all[0], 50);
  assert.equal(none.length, 0, 'no older messages before the very first');
});

await check('pagination skips messages deleted for the viewer', async () => {
  resetStore();
  const thread = await findOrCreateConversation('u1', 'u2');
  for (let i = 0; i < 6; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await sendMessage({ conversationId: thread.id, senderId: 'u1', text: `m${i}`, conversation: thread });
  }
  const all = await getMessages(thread.id, 200);
  const msgs = store.get('messages');
  const deleted = all[2];
  msgs.set(deleted.id, { ...msgs.get(deleted.id), deletedFor: ['u1'] });
  const older = await getOlderMessages(thread.id, all[5], 50, 'u1');
  assert.ok(!older.some((m) => m.id === deleted.id));
  assert.ok(!all[0].deletedFor);
});

await check('watchMessages delivers a bounded newest window, oldest-first', async () => {
  resetStore();
  const thread = await findOrCreateConversation('w1', 'w2');
  for (let i = 0; i < 30; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await sendMessage({ conversationId: thread.id, senderId: 'w1', text: `w ${i}`, conversation: thread });
  }
  // Deterministic ordering: spread the timestamps so the sort is unambiguous.
  {
    const msgs = store.get('messages');
    for (const [id, data] of msgs) {
      const n = Number(String(data.text).split(' ')[1]);
      msgs.set(id, { ...data, createdAt: new Date(1000 + n * 1000) });
    }
  }
  const delivered = await new Promise((resolve) => {
    const rows = [];
    watchMessages(thread.id, { limit: 10 }, (batch) => rows.push(batch), () => resolve(rows));
    // Mock listener fires once asynchronously.
    setTimeout(() => resolve(rows), 20);
  });
  assert.ok(delivered.length >= 1, 'watcher must deliver at least one batch');
  const batch = delivered[0];
  assert.equal(batch.length, 10, 'bounded to the requested window');
  assert.equal(batch[0].text, 'w 20', 'oldest-first ordering');
  assert.equal(batch[9].text, 'w 29', 'newest message last');
});

console.log(`\n${passed} assertions passed.`);
