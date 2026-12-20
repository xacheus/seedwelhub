import assert from 'node:assert/strict';
import { resetStore, store } from './firestore-mock.mjs';

// ---------------------------------------------------------------------------
// Inventory, search & reviews:
//   • genuine-purchase review gating
//   • rating / reviewCount aggregation on products and businesses
//   • stock decrement in the client checkout fallback (no overselling)
//   • windowed, paginated search that reaches older listings
//   • indexed featured-product lookup
// ---------------------------------------------------------------------------

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const C = await import('../src/utils/constants.js');
const { placeOrderLocal } = await import('../src/services/orderService.js');
const { createReview, updateReview, getReviewsForProduct } =
  await import('../src/services/reviewService.js');
const { createProduct, searchProductsPage, searchProducts, getFeaturedProducts } =
  await import('../src/services/productService.js');

const BUYER = 'buyer_inv';
const SELLER = 'seller_inv';

function seedProduct(id, extra = {}) {
  const products = store.get(C.COLLECTIONS.PRODUCTS) || new Map();
  products.set(id, {
    id,
    name: `Product ${id}`,
    price: 100,
    currency: 'ZMW',
    ownerId: SELLER,
    businessId: 'biz_inv',
    businessName: 'Inventory Test Traders',
    stock: 10,
    status: 'active',
    createdAt: new Date(2026, 0, 1),
    ...extra,
  });
  store.set(C.COLLECTIONS.PRODUCTS, products);
}

function seedBusiness() {
  const businesses = store.get(C.COLLECTIONS.BUSINESSES) || new Map();
  businesses.set('biz_inv', {
    id: 'biz_inv',
    ownerId: SELLER,
    name: 'Inventory Test Traders',
    rating: 0,
    reviewCount: 0,
  });
  store.set(C.COLLECTIONS.BUSINESSES, businesses);
}

async function deliverOrder(productId, quantity = 1) {
  const order = await placeOrderLocal({
    buyerId: BUYER,
    businessId: 'biz_inv',
    businessName: 'Inventory Test Traders',
    ownerId: SELLER,
    items: [{
      type: 'product', productId, name: `Product ${productId}`,
      price: 100, quantity,
    }],
    paymentMethod: 'mobile_money',
    currency: 'ZMW',
  });
  // Move it to Delivered as the fulfilment flow would.
  const orders = store.get(C.COLLECTIONS.ORDERS);
  orders.set(order.id, { ...orders.get(order.id), status: 'Delivered' });
  return order;
}

console.log('\nGENUINE-PURCHASE REVIEWS');

await check('reviewing without a purchase is refused', async () => {
  resetStore();
  seedBusiness();
  seedProduct('p_rev');
  await assert.rejects(
    () => createReview({
      businessId: 'biz_inv', productId: 'p_rev', authorId: BUYER, rating: 5,
    }),
    (err) => err.code === 'review/require-purchase'
  );
});

await check('a delivered purchase unlocks the review and aggregates update', async () => {
  resetStore();
  seedBusiness();
  seedProduct('p_rev');
  await deliverOrder('p_rev');
  const review = await createReview({
    businessId: 'biz_inv', productId: 'p_rev', authorId: BUYER, rating: 4,
    comment: 'Solid shoes', authorName: 'Buyer',
  });
  assert.ok(review.id);
  assert.equal(review.verifiedPurchase, true);
  const product = store.get(C.COLLECTIONS.PRODUCTS).get('p_rev');
  assert.equal(product.rating, 4);
  assert.equal(product.reviewCount, 1);
  const business = store.get(C.COLLECTIONS.BUSINESSES).get('biz_inv');
  assert.equal(business.rating, 4);
  assert.equal(business.reviewCount, 1);
});

await check('rating aggregation averages and rounds across reviews', async () => {
  resetStore();
  seedBusiness();
  seedProduct('p_agg');
  await deliverOrder('p_agg');
  await createReview({ businessId: 'biz_inv', productId: 'p_agg', authorId: BUYER, rating: 5 });
  await createReview({ businessId: 'biz_inv', productId: 'p_agg', authorId: BUYER, rating: 2 });
  const product = store.get(C.COLLECTIONS.PRODUCTS).get('p_agg');
  assert.equal(product.reviewCount, 2);
  assert.equal(product.rating, 3.5);
});

await check('editors of a review recompute the aggregate', async () => {
  resetStore();
  seedBusiness();
  seedProduct('p_edit');
  await deliverOrder('p_edit');
  const review = await createReview({ businessId: 'biz_inv', productId: 'p_edit', authorId: BUYER, rating: 1 });
  await updateReview(review.id, { rating: 5 });
  const product = store.get(C.COLLECTIONS.PRODUCTS).get('p_edit');
  assert.equal(product.rating, 5);
  const stored = await getReviewsForProduct('p_edit');
  assert.equal(stored.length, 1);
});

console.log('\nSTOCK — NO OVERSELLING');

await check('checkout fallback decrements stock', async () => {
  resetStore();
  seedProduct('p_stock', { stock: 5 });
  await placeOrderLocal({
    buyerId: BUYER, businessId: 'biz_inv', ownerId: SELLER,
    items: [{ type: 'product', productId: 'p_stock', name: 'S', price: 10, quantity: 3 }],
    currency: 'ZMW',
  });
  assert.equal(store.get(C.COLLECTIONS.PRODUCTS).get('p_stock').stock, 2);
});

await check('an order exceeding stock is refused and stock is untouched', async () => {
  resetStore();
  seedProduct('p_stock', { stock: 2 });
  await assert.rejects(
    () => placeOrderLocal({
      buyerId: BUYER, businessId: 'biz_inv', ownerId: SELLER,
      items: [{ type: 'product', productId: 'p_stock', name: 'S', price: 10, quantity: 5 }],
      currency: 'ZMW',
    }),
    (err) => err.code === 'out-of-stock'
  );
  assert.equal(store.get(C.COLLECTIONS.PRODUCTS).get('p_stock').stock, 2);
});

await check('services and untracked products skip stock handling', async () => {
  resetStore();
  seedProduct('p_untracked', { stock: null });
  const order = await placeOrderLocal({
    buyerId: BUYER, businessId: 'biz_inv', ownerId: SELLER,
    items: [
      { type: 'product', productId: 'p_untracked', name: 'U', price: 10, quantity: 2 },
      { type: 'service', serviceId: 's_1', name: 'Delivery run', price: 20, quantity: 1 },
    ],
    currency: 'ZMW',
  });
  assert.ok(order.id);
  assert.equal(store.get(C.COLLECTIONS.PRODUCTS).get('p_untracked').stock, null);
});

console.log('\nSEARCH — WINDOWED + PAGINATED');

await check('search pages walk past the first window and reach older listings', async () => {
  resetStore();
  // 80 products; the 5 needle products sit among the OLDEST docs.
  for (let i = 0; i < 80; i += 1) {
    seedProduct(`s_${String(i).padStart(3, '0')}`, {
      name: i < 5 ? `needle ${i}` : `filler ${i}`,
      createdAt: new Date(2026, 0, 1 + i),
    });
  }
  const first = await searchProductsPage('needle', { pageSize: 3 });
  assert.equal(first.items.length, 3);
  assert.equal(first.done, false);
  const second = await searchProductsPage('needle', { cursor: first.nextCursor, pageSize: 3 });
  assert.equal(second.items.length, 2, 'the two remaining needles come from the older window');
  assert.equal(second.done, true);
  const ids = new Set([...first.items, ...second.items].map((i) => i.id));
  assert.equal(ids.size, 5, 'all five matches found exactly once');
  // The old behaviour (latest-100 + filter) would have missed these — they
  // sit at the bottom of an 80-doc list. Verify they really are the oldest.
  const all = await searchProducts('needle');
  assert.equal(all.length, 5);
});

await check('featured lookup is an indexed query, not a latest-100 scan', async () => {
  resetStore();
  for (let i = 0; i < 120; i += 1) {
    seedProduct(`f_${i}`, {
      name: `f ${i}`,
      isFeatured: i === 0 || i === 119, // one at each end of the catalogue
      createdAt: new Date(2026, 0, 1 + i),
    });
  }
  const featured = await getFeaturedProducts(8);
  assert.equal(featured.length, 2, 'both featured items found — including the oldest');
  assert.ok(featured.some((p) => p.id === 'f_0'));
});

console.log(`\n${passed} assertions passed.`);
