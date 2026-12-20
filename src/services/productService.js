import { createDoc, getById, patchDoc, removeDoc, queryOnce, windowedSearch } from './_base';
import { where, orderBy, limit } from '../firebase/firestore';
import { COLLECTIONS } from '../utils/constants';

const COL = COLLECTIONS.PRODUCTS;

export function getProduct(id) {
  return getById(COL, id);
}

export function getProductsByOwner(ownerId) {
  return queryOnce(COL, [where('ownerId', '==', ownerId)], {
    orderBy: ['createdAt', 'desc'],
  });
}

export function getProductsByBusiness(businessId) {
  return queryOnce(COL, [where('businessId', '==', businessId)], {
    orderBy: ['createdAt', 'desc'],
  });
}

export async function getFeaturedProducts(count = 8) {
  // Indexed query — featured products are found directly instead of scanning
  // the latest 100 docs and filtering client-side (which missed older
  // featured listings).
  const featured = await queryOnce(COL, [where('isFeatured', '==', true)], {
    orderBy: ['createdAt', 'desc'],
    limit: count,
  });
  return featured;
}

export function getLatestProducts(count = 12) {
  return queryOnce(COL, [], { orderBy: ['createdAt', 'desc'], limit: count });
}

export function getProductsByCategory(category, count = 12) {
  return queryOnce(COL, [where('category', '==', category)], {
    orderBy: ['createdAt', 'desc'],
    limit: count,
  });
}

export async function createProduct(ownerId, data) {
  return createDoc(COL, {
    ...data,
    ownerId,
    isFeatured: false,
    status: 'active',
    rating: 0,
    reviewCount: 0,
    availability: 'available',
  });
}

export async function updateProduct(id, data) {
  return patchDoc(COL, id, data);
}

export async function setProductFeatured(id, isFeatured) {
  return patchDoc(COL, id, { isFeatured });
}

// Simple paginated listing for the marketplace.
export function marketplaceProducts({ cursor, pageSize = 12, category, businessId } = {}) {
  const constraints = [];
  if (category) constraints.push(where('category', '==', category));
  if (businessId) constraints.push(where('businessId', '==', businessId));
  return pageQuery(COL, constraints, {
    orderBy: ['createdAt', 'desc'],
    pageSize,
    cursor,
  });
}

// ---------------------------------------------------------------------------
// Search — windowed, paginated.
//
// Firestore has no full-text index, so search walks the listing in bounded
// windows ordered by `createdAt` (a Firestore index) and filters each window.
// Unlike the old "latest 100 docs" scan, older listings are reachable and
// results paginate: each request scans a bounded number of documents and
// returns one page of matches plus a cursor for the next.
// ---------------------------------------------------------------------------

const matchesTerm = (item, term) => {
  const haystack = `${item.name || ''} ${item.description || ''} ${item.category || ''} ${item.businessName || ''}`.toLowerCase();
  return haystack.includes(String(term || '').toLowerCase());
};

/**
 * One page of search results (windowed + paginated — see
 * `_base.windowedSearch` for the pattern and rationale).
 */
export function searchProductsPage(term, opts = {}) {
  return windowedSearch(COL, (doc) => !term || matchesTerm(doc, term), opts);
}

/** Full result list, bounded by `maxScan` scanned documents. */
export async function searchProducts(term, { maxScan = 300 } = {}) {
  const all = [];
  let cursor = null;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const page = await searchProductsPage(term, { cursor, pageSize: 50, maxScan });
    all.push(...page.items);
    if (page.done || page.items.length === 0) break;
    cursor = page.nextCursor;
  }
  return all;
}

export function deleteProduct(id) {
  return removeDoc(COL, id);
}

// Bulk create for the CSV importer. Rows are saved one at a time so one bad
// row cannot abort the whole import; failures come back with their line number.
export async function bulkCreateProducts(ownerId, businessId, businessName, rows) {
  const results = { created: 0, failed: [] };
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    try {
      // eslint-disable-next-line no-await-in-loop
      await createProduct(ownerId, { ...row, businessId, businessName });
      results.created += 1;
    } catch (err) {
      results.failed.push({ row: i + 2, message: err.message || 'Could not save this row.' });
    }
  }
  return results;
}
