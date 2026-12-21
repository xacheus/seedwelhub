import { createDoc, getById, patchDoc, removeDoc, queryOnce } from './_base';
import { pageQuery } from './_pagination';
import { where } from '../firebase/firestore';
import { COLLECTIONS } from '../utils/constants';

const COL = COLLECTIONS.PRODUCTS;

const cap = (value, fallback, max) =>
  Math.min(max, Math.max(1, Math.floor(Number(value) || fallback)));

export function getProduct(id) {
  return getById(COL, id);
}

export function getProductsByOwner(ownerId, count = 100) {
  const limitCount = cap(count, 100, 200);
  return queryOnce(COL, [where('ownerId', '==', ownerId)], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
  });
}

// Bounded, index-free: `businessId ==` + server `limit` (no server orderBy next
// to `where`), then client sort by createdAt desc and slice to `count`.
// Default `count = 150` keeps seller views generous; storefront pages pass a
// smaller count (e.g. 36).
export function getProductsByBusiness(businessId, count = 150) {
  const limitCount = cap(count, 150, 200);
  return queryOnce(COL, [where('businessId', '==', businessId)], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
  });
}

export function getFeaturedProducts(count = 8, options = {}) {
  const limitCount = cap(count, 8, 50);
  // where('isFeatured') runs on the server (so older featured listings outside
  // the latest-100 are still found), bounded server window with NO server
  // orderBy (no composite index), client sorted and sliced.
  return queryOnce(COL, [where('isFeatured', '==', true)], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
    window: 100,
    cache: true,
    ttl: 45000,
    cacheKey: ['featured', limitCount],
    force: options.force === true,
  });
}

export function getLatestProducts(count = 12, options = {}) {
  const limitCount = cap(count, 12, 100);
  // Unfiltered: single-field `orderBy('createdAt')` + `limit` on server.
  return queryOnce(COL, [], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
    cache: true,
    ttl: 30000,
    cacheKey: ['latest', limitCount],
    force: options.force === true,
  });
}

export function getProductsByCategory(category, count = 12) {
  const limitCount = cap(count, 12, 50);
  return queryOnce(COL, [where('category', '==', category)], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
    cache: true,
    ttl: 30000,
    cacheKey: ['category', category || '', limitCount],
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

// Paginated marketplace browsing.
// - No filters: real server key-set pages (`orderBy('createdAt')` + `limit(12)`
//   + `startAfter`) so each page downloads only ~12 product docs.
// - Category/business filter: bounded 120-doc index-free window (server `limit`,
//   no server `orderBy`), cached briefly so "Load more" slices locally instead
//   of re-downloading the category. Never fetches a whole category unbounded.
export function marketplaceProducts({ cursor, pageSize = 12, category, businessId } = {}) {
  const constraints = [];
  if (category) constraints.push(where('category', '==', category));
  if (businessId) constraints.push(where('businessId', '==', businessId));
  return pageQuery(COL, constraints, {
    orderBy: ['createdAt', 'desc'],
    pageSize,
    cursor,
    window: 120,
    cacheKey: constraints.length
      ? ['mkt-window', category || '', businessId || '']
      : undefined,
  });
}

// ---------------------------------------------------------------------------
// Search — windowed, paginated, category-filtered inside `matches`.
// ---------------------------------------------------------------------------

const matchesTerm = (item, term) => {
  const haystack = `${item.name || ''} ${item.description || ''} ${item.category || ''} ${item.businessName || ''}`.toLowerCase();
  return haystack.includes(String(term || '').toLowerCase());
};

/**
 * One page of search results. `opts.category` filters inside the `matches`
 * predicate BEFORE slicing `pageSize`, while `windowedSearch` scans single-field
 * `createdAt` windows (no composite index). Each call scans ≤ `opts.maxScan`
 * docs and shares raw windows briefly via short-TTL cache.
 */
export function searchProductsPage(term, opts = {}) {
  const { category, ...searchOpts } = opts || {};
  // Loaded lazily so first-paint bundle excludes search walker.
  return import('./_windowedSearch').then(({ windowedSearch }) =>
    windowedSearch(
    COL,
    (doc) => (!category || doc.category === category) && (!term || matchesTerm(doc, term)),
      searchOpts
    )
  );
}

/** Full result list bounded by `maxScan` total documents scanned across pages. */
export async function searchProducts(term, { maxScan = 300, category } = {}) {
  const budget = Math.max(1, Math.floor(Number(maxScan) || 300));
  const all = [];
  let cursor = null;
  let scannedTotal = 0;
  while (scannedTotal < budget) {
    const remaining = budget - scannedTotal;
    // eslint-disable-next-line no-await-in-loop
    const page = await searchProductsPage(term, {
      cursor,
      pageSize: Math.min(50, remaining),
      maxScan: remaining,
      category,
    });
    all.push(...page.items);
    scannedTotal += Number(page.scanned) || 0;
    if (page.done || page.items.length === 0 || !page.nextCursor) break;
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
