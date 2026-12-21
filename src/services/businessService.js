import { createDoc, getById, patchDoc, saveDoc, queryOnce } from './_base';
import { where, serverTimestamp } from '../firebase/firestore';
import { COLLECTIONS } from '../utils/constants';

const COL = COLLECTIONS.BUSINESSES;
const MEMBERS = COLLECTIONS.BUSINESS_MEMBERS;

const cap = (value, fallback, max) =>
  Math.min(max, Math.max(1, Math.floor(Number(value) || fallback)));

export function getBusiness(id) {
  return getById(COL, id);
}

export function getBusinessesByOwner(ownerId, count = 20) {
  const limitCount = cap(count, 20, 100);
  return queryOnce(COL, [where('ownerId', '==', ownerId)], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
  });
}

export function getBusinessesByMember(uid) {
  // Single equality filter on server (no composite index needed); active-only
  // filter applied client-side on a bounded 50-doc window.
  return queryOnce(
    MEMBERS,
    [where('uid', '==', uid)],
    { orderBy: ['createdAt', 'desc'], limit: 50 }
  ).then((list) => (list || []).filter((m) => m.status === 'active'));
}

export function getFeaturedBusinesses(count = 6, options = {}) {
  const limitCount = cap(count, 6, 50);
  // Server equality filter `isFeatured == true` + bounded `limit` (NO server
  // `orderBy` -> no composite index) + client sort by createdAt desc.
  return queryOnce(COL, [where('isFeatured', '==', true)], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
    window: 100,
    cache: true,
    ttl: 45000,
    cacheKey: ['featured-businesses', limitCount],
    force: options.force === true,
  });
}

export async function createBusiness(ownerId, data) {
  const doc = await createDoc(COL, {
    ...data,
    ownerId,
    isVerified: false,
    isFeatured: false,
    rating: 0,
    reviewCount: 0,
    status: 'active',
  });
  // Add founder as an active member of the business.
  await createDoc(MEMBERS, {
    businessId: doc.id,
    uid: ownerId,
    role: 'owner',
    status: 'active',
    createdAt: serverTimestamp(),
  });
  return doc;
}

export async function updateBusiness(id, data) {
  return patchDoc(COL, id, data);
}

export async function setBusinessVerification(id, isVerified) {
  return patchDoc(COL, id, { isVerified });
}

export async function setBusinessFeatured(id, isFeatured) {
  return patchDoc(COL, id, { isFeatured });
}

export function getBusinessesByCategory(category, count = 24) {
  const limitCount = cap(count, 24, 60);
  return queryOnce(COL, [where('category', '==', category)], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
  });
}

export function getAllBusinesses(count = 60, options = {}) {
  const limitCount = cap(count, 60, 120);
  return queryOnce(COL, [], {
    orderBy: ['createdAt', 'desc'],
    limit: limitCount,
    cache: true,
    ttl: 30000,
    cacheKey: ['all-businesses', limitCount],
    force: options.force === true,
  });
}

const matchesTerm = (item, term) =>
  (item.name || '').toLowerCase().includes(String(term || '').toLowerCase()) ||
  (item.category || '').toLowerCase().includes(String(term || '').toLowerCase()) ||
  (item.city || '').toLowerCase().includes(String(term || '').toLowerCase());

export function searchBusinessesPage(term, opts = {}) {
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

export async function searchBusinesses(term, { maxScan = 300, category } = {}) {
  const budget = Math.max(1, Math.floor(Number(maxScan) || 300));
  const all = [];
  let cursor = null;
  let scannedTotal = 0;
  while (scannedTotal < budget) {
    const remaining = budget - scannedTotal;
    // eslint-disable-next-line no-await-in-loop
    const page = await searchBusinessesPage(term, {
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
