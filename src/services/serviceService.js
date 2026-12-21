import { createDoc, getById, patchDoc, queryOnce } from './_base';
import { where } from '../firebase/firestore';
import { COLLECTIONS } from '../utils/constants';

const COL = COLLECTIONS.SERVICES;

const cap = (value, fallback, max) =>
  Math.min(max, Math.max(1, Math.floor(Number(value) || fallback)));

export function getService(id) {
  return getById(COL, id);
}

// Bounded, index-free (`businessId` equality + server `limit`, client sort).
export function getServicesByBusiness(businessId, count = 150) {
  const limitCount = cap(count, 150, 200);
  return queryOnce(COL, [where('businessId', '==', businessId)], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
  });
}

export function getServicesByOwner(ownerId, count = 100) {
  const limitCount = cap(count, 100, 200);
  return queryOnce(COL, [where('ownerId', '==', ownerId)], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
  });
}

export function getLatestServices(count = 12, options = {}) {
  const limitCount = cap(count, 12, 100);
  return queryOnce(COL, [], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
    cache: true,
    ttl: 30000,
    cacheKey: ['latest-services', limitCount],
    force: options.force === true,
  });
}

export function getServicesByCategory(category, count = 12) {
  const limitCount = cap(count, 12, 50);
  return queryOnce(COL, [where('category', '==', category)], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
    cache: true,
    ttl: 30000,
    cacheKey: ['services-category', category || '', limitCount],
  });
}

export async function createService(ownerId, data) {
  return createDoc(COL, {
    ...data,
    ownerId,
    status: 'active',
    availability: 'available',
    rating: 0,
    reviewCount: 0,
  });
}

export async function updateService(id, data) {
  return patchDoc(COL, id, data);
}

const matchesTerm = (item, term) => {
  const haystack = `${item.name || ''} ${item.description || ''} ${item.category || ''} ${item.businessName || ''}`.toLowerCase();
  return haystack.includes(String(term || '').toLowerCase());
};

export function searchServicesPage(term, opts = {}) {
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

export async function searchServices(term, { maxScan = 300, category } = {}) {
  const budget = Math.max(1, Math.floor(Number(maxScan) || 300));
  const all = [];
  let cursor = null;
  let scannedTotal = 0;
  while (scannedTotal < budget) {
    const remaining = budget - scannedTotal;
    // eslint-disable-next-line no-await-in-loop
    const page = await searchServicesPage(term, {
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
