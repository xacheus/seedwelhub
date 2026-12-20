import { createDoc, getById, patchDoc, queryOnce, windowedSearch } from './_base';
import { where, orderBy, limit } from '../firebase/firestore';
import { COLLECTIONS } from '../utils/constants';

const COL = COLLECTIONS.SERVICES;

export function getService(id) {
  return getById(COL, id);
}

export function getServicesByBusiness(businessId) {
  return queryOnce(COL, [where('businessId', '==', businessId)], {
    orderBy: ['createdAt', 'desc'],
  });
}

export function getServicesByOwner(ownerId) {
  return queryOnce(COL, [where('ownerId', '==', ownerId)], {
    orderBy: ['createdAt', 'desc'],
  });
}

export function getLatestServices(count = 12) {
  return queryOnce(COL, [], { orderBy: ['createdAt', 'desc'], limit: count });
}

export function getServicesByCategory(category) {
  return queryOnce(COL, [where('category', '==', category)], {
    orderBy: ['createdAt', 'desc'],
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

/**
 * One page of service search results (windowed + paginated — see
 * `_base.windowedSearch` for the pattern and rationale).
 */
export function searchServicesPage(term, opts = {}) {
  return windowedSearch(COL, (doc) => !term || matchesTerm(doc, term), opts);
}

export async function searchServices(term, { maxScan = 300 } = {}) {
  const all = [];
  let cursor = null;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const page = await searchServicesPage(term, { cursor, pageSize: 50, maxScan });
    all.push(...page.items);
    if (page.done || page.items.length === 0) break;
    cursor = page.nextCursor;
  }
  return all;
}
