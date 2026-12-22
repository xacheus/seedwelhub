// Verifies the shared document model normalises every entity type correctly.
// Run with: node scripts/verify-documents.mjs
import assert from 'node:assert/strict';

// Stub the browser-only asset imports the model tree pulls in.
const { buildDocument, normalizeInvoiceStatus } = await import('../src/documents/model.js');
const { DOCUMENT_TYPES, INVOICE_STATUS } = await import('../src/utils/constants.js');

let passed = 0;
const check = (name, fn) => {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (err) { console.error(`  ✗ ${name}\n    ${err.message}`); process.exitCode = 1; }
};

const business = {
  id: 'b1', name: 'Copper Belt Supplies', ownerName: 'A. Phiri',
  email: 'sales@copperbelt.test', phone: '+260 97 000 0000',
  address: 'Lusaka, Zambia', currency: 'ZMW',
};

console.log('\nRECEIPT');
const receipt = buildDocument(DOCUMENT_TYPES.RECEIPT, {
  receiptNumber: 'SH-RCP-000001',
  customerName: 'John Banda', customerPhone: '+260 96 111 1111',
  amount: 750, currency: 'ZMW', paymentMethod: 'mobile_money',
  paymentReference: 'MP240903.1423.A1', orderNumber: 'ORD-1',
  verificationCode: 'ABC123',
  items: [
    { name: 'Product A', quantity: 2, price: 250 },
    { name: 'Product B', quantity: 1, price: 250 },
  ],
}, { business });

check('title is PAYMENT RECEIPT', () => assert.equal(receipt.title, 'PAYMENT RECEIPT'));
check('number carries SH-RCP prefix', () => assert.match(receipt.number, /^SH-RCP-\d{6}$/));
check('seller resolved from business', () => assert.equal(receipt.seller.name, 'Copper Belt Supplies'));
check('buyer resolved', () => assert.equal(receipt.customer.name, 'John Banda'));
check('items normalised', () => assert.equal(receipt.items.length, 2));
check('line amount = qty x price', () => assert.equal(receipt.items[0].amount, 500));
check('subtotal computed', () => {
  const sub = receipt.totals.find(t => t.label === 'Subtotal');
  assert.equal(sub.value, 750);
});
check('total paid marked strong', () => {
  const total = receipt.totals.find(t => t.label === 'Total Paid');
  assert.equal(total.value, 750); assert.equal(total.strong, true);
});
check('status PAID', () => assert.equal(receipt.statusLabel, 'PAID'));
check('currency inherited', () => assert.equal(receipt.currency, 'ZMW'));
check('verification preserved', () => assert.equal(receipt.verificationCode, 'ABC123'));

console.log('\nINVOICE');
const invoice = buildDocument(DOCUMENT_TYPES.INVOICE, {
  invoiceNumber: 'SH-INV-000001', status: 'sent',
  customerName: 'Jane Zulu', currency: 'ZMW',
  total: 1150, amountPaid: 150, balance: 1000, deliveryFee: 50,
  dueDate: '2026-10-01',
  items: [{ name: 'Consulting', quantity: 10, unitPrice: 100, tax: 10 }],
}, { business });

check('title is INVOICE', () => assert.equal(invoice.title, 'INVOICE'));
check('tax computed per line', () => assert.equal(invoice.items[0].tax, 100));
check('line amount includes tax', () => assert.equal(invoice.items[0].amount, 1100));
check('balance due present', () => {
  const bal = invoice.totals.find(t => t.label === 'Balance due');
  assert.equal(bal.value, 1000);
});
check('delivery shown', () => assert.ok(invoice.totals.some(t => t.label === 'Delivery')));
check('status label uppercased', () => assert.equal(invoice.statusLabel, 'SENT'));

console.log('\nLEGACY INVOICE STATUS');
check('unpaid maps to sent', () => assert.equal(normalizeInvoiceStatus('unpaid'), INVOICE_STATUS.SENT));
check('paid stays paid', () => assert.equal(normalizeInvoiceStatus('paid'), INVOICE_STATUS.PAID));
check('unknown falls back to draft', () => assert.equal(normalizeInvoiceStatus('zzz'), INVOICE_STATUS.DRAFT));
check('legacy invoice still renders', () => {
  const legacy = buildDocument(DOCUMENT_TYPES.INVOICE, {
    invoiceNumber: 'INV-1', status: 'unpaid', total: 100, items: [],
  }, { business });
  assert.equal(legacy.statusLabel, 'SENT');
});

console.log('\nQUOTATION');
const quotation = buildDocument(DOCUMENT_TYPES.QUOTATION, {
  quotationNumber: 'SH-QUO-000001', status: 'sent',
  customerName: 'Mary Mwale', currency: 'ZMW',
  validUntil: '2026-10-15', deliveryFee: 200,
  terms: 'Payment on delivery.', sellerNotes: 'Bulk discount applied.',
  items: [{ name: 'Maize (50kg)', quantity: 20, unitPrice: 300 }],
}, { business });

check('title is QUOTATION', () => assert.equal(quotation.title, 'QUOTATION'));
check('prepared-for heading data', () => assert.equal(quotation.customer.name, 'Mary Mwale'));
check('valid until in meta', () => assert.ok(quotation.meta.some(m => m.label === 'Valid until')));
check('delivery included in totals', () => {
  const d = quotation.totals.find(t => t.label === 'Delivery');
  assert.equal(d.value, 200);
});
check('total = items + delivery', () => {
  const t = quotation.totals.find(x => x.label === 'Total');
  assert.equal(t.value, 6200);
});
check('terms carried', () => assert.equal(quotation.terms, 'Payment on delivery.'));
check('seller notes carried', () => assert.equal(quotation.notes, 'Bulk discount applied.'));

console.log('\nORDER CONFIRMATION');
const order = buildDocument(DOCUMENT_TYPES.ORDER_CONFIRMATION, {
  orderNumber: 'ORD-20260903-0001', status: 'Order Placed',
  paymentStatus: 'pending', buyerName: 'Peter N', currency: 'ZMW',
  subtotal: 500, deliveryFee: 50, total: 550, address: 'Kabulonga',
  items: [{ name: 'Chair', quantity: 5, price: 100 }],
}, { business });
check('title is ORDER CONFIRMATION', () => assert.equal(order.title, 'ORDER CONFIRMATION'));
check('order total correct', () => {
  const t = order.totals.find(x => x.label === 'Total');
  assert.equal(t.value, 550);
});

console.log('\nPAYMENT CONFIRMATION');
const pay = buildDocument(DOCUMENT_TYPES.PAYMENT_CONFIRMATION, {
  reference: 'PAY-XY12-3456', amount: 750, method: 'bank_transfer',
  transactionReference: 'TRX99', currency: 'ZMW',
}, { business });
check('title is PAYMENT CONFIRMATION', () => assert.equal(pay.title, 'PAYMENT CONFIRMATION'));
check('amount confirmed', () => assert.equal(pay.totals[0].value, 750));

console.log('\nEDGE CASES');
check('missing data never throws', () => {
  const d = buildDocument(DOCUMENT_TYPES.RECEIPT, {}, {});
  assert.equal(d.number, '—');
  assert.equal(d.seller.name, 'Seller');
  assert.equal(d.customer.name, 'Customer');
});
check('null items handled', () => {
  const d = buildDocument(DOCUMENT_TYPES.INVOICE, { items: null }, {});
  assert.deepEqual(d.items, []);
});
check('string numbers coerced', () => {
  const d = buildDocument(DOCUMENT_TYPES.INVOICE, {
    items: [{ name: 'X', quantity: '3', unitPrice: '25.50' }],
  }, {});
  assert.equal(d.items[0].amount, 76.5);
});
check('discount reduces line amount', () => {
  const d = buildDocument(DOCUMENT_TYPES.INVOICE, {
    items: [{ name: 'X', quantity: 2, unitPrice: 100, discount: 50 }],
  }, {});
  assert.equal(d.items[0].amount, 150);
});

// ---------------------------------------------------------------------------
// PDF layout regression. The downloaded quotation (SH-QUO-000003) printed its
// second meta row ("VALID UNTIL" / "PREFERRED DELIVERY") straight on top of
// the first row's values, wrapped party names over their detail lines, and
// silently dropped every wrapped line after the first of a meta value. The
// PDF writer lays text out with absolute coordinates, so record every
// pdf.text() call (jsPDF copies API.text onto each instance at construction,
// which is the seam used here) and assert no two lines land on each other.
// ---------------------------------------------------------------------------
console.log('\nPDF LAYOUT');
const { jsPDF } = await import('jspdf');
const { generateDocumentPdf } = await import('../src/documents/pdf.js');
const realText = new jsPDF({ unit: 'pt', format: 'a4' }).text;
const textCalls = [];
jsPDF.API.text = function (...args) {
  const [text, x, y, options] = args;
  // jsPDF steps wrapped lines by fontSize * 1.15; 12pt estimates that step
  // across the 8.5-11pt sizes the document layout uses.
  const lines = Array.isArray(text) ? text : [text];
  lines.forEach((line, i) => {
    let width = 0;
    try { width = this.getTextWidth(String(line)); } catch { /* unmeasured lines just cannot be flagged */ }
    const rightAligned = options && options.align === 'right';
    textCalls.push({
      text: String(line),
      y: y + i * 12,
      x0: rightAligned ? x - width : x,
      x1: rightAligned ? x : x + width,
    });
  });
  return realText.apply(this, args);
};

const findOverlaps = (calls) => {
  const overlaps = [];
  for (let i = 0; i < calls.length; i += 1) {
    for (let j = i + 1; j < calls.length; j += 1) {
      const a = calls[i];
      const b = calls[j];
      const xOverlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      if (xOverlap > 2 && Math.abs(a.y - b.y) < 9) {
        overlaps.push(`"${a.text}" over "${b.text}"`);
      }
    }
  }
  return overlaps;
};

// Mirrors the reported quotation: four meta entries fill two rows.
const screenshotQuotation = buildDocument(DOCUMENT_TYPES.QUOTATION, {
  quotationNumber: 'SH-QUO-000003', status: 'draft', currency: 'ZMW',
  createdAt: '2026-12-22', validUntil: null,
  requestedDelivery: 'Within 3 weeks delivery',
  customerName: 'zacheussimbaya@gmail.com', customerEmail: 'zacheussimbaya@gmail.com',
  items: [], total: 0,
}, { business: {
  name: 'Seedwel Investment Limited', email: 'zacheussimbaya@gmail.com',
  phone: '+260973028342', city: 'Kabwe', country: 'Chama', currency: 'ZMW',
}});

textCalls.length = 0;
const pdfBlob = await generateDocumentPdf(screenshotQuotation, { download: false });
const screenshotCalls = [...textCalls];

// Same document pushed until its meta value and party names actually wrap.
const longDelivery = 'Delivery to warehouse gate number twelve beside the northern loading yard within three weeks';
const wrappingQuotation = buildDocument(DOCUMENT_TYPES.QUOTATION, {
  quotationNumber: 'SH-QUO-000099', status: 'sent', currency: 'ZMW',
  createdAt: '2026-12-22', validUntil: '2027-01-22',
  requestedDelivery: longDelivery,
  customerName: 'A Very Long Enterprise Company Limited Trading Asd',
  customerEmail: 'someone.with.a.rather.long.email.address@example-company.com',
  items: [{ name: 'A very long item description that definitely wraps onto a second line in the items table', quantity: 2, unitPrice: 100 }],
  sellerNotes: 'Please confirm receipt of this quotation and note that prices remain valid subject to stock availability at the time of ordering.',
}, { business: {
  name: 'Seedwel Investment Limited International Holdings',
  email: 'sales@seedwel-investment-limited-company.example',
  phone: '+260973028342', city: 'Kabwe', country: 'Zambia', currency: 'ZMW',
}});

textCalls.length = 0;
await generateDocumentPdf(wrappingQuotation, { download: false });
const wrappingCalls = [...textCalls];
delete jsPDF.API.text;

check('quotation PDF generates', () => assert.ok(pdfBlob && pdfBlob.size > 0));
check('second meta row clears the first row values', () => {
  const number = screenshotCalls.find((c) => c.text === 'SH-QUO-000003');
  const validUntil = screenshotCalls.find((c) => c.text === 'VALID UNTIL');
  assert.ok(number && validUntil, 'expected meta lines to be drawn');
  assert.ok(
    validUntil.y - number.y >= 12,
    `VALID UNTIL at y=${validUntil.y} sits on SH-QUO-000003 at y=${number.y}`
  );
});
check('no overlapping text in the reported quotation PDF', () => {
  const overlaps = findOverlaps(screenshotCalls);
  assert.deepEqual(overlaps, [], overlaps.join('; '));
});
check('no overlapping text when names and values wrap', () => {
  const overlaps = findOverlaps(wrappingCalls);
  assert.deepEqual(overlaps, [], overlaps.join('; '));
});
check('wrapped meta values are not truncated', () => {
  assert.ok(wrappingCalls.map((c) => c.text).join(' ').includes('northern loading yard'));
});
check('wrapped party names clear the lines below them', () => {
  const holdings = wrappingCalls.find((c) => c.text === 'Holdings');
  const email = wrappingCalls.find((c) => c.text.startsWith('sales@'));
  assert.ok(holdings && email, 'expected the wrapped name and email lines');
  assert.ok(email.y - holdings.y >= 9, `email at y=${email.y} sits on "Holdings" at y=${holdings.y}`);
});

console.log(`\n${passed} assertions passed.`);
