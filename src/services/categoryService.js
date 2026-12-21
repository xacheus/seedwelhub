import { queryOnce } from './_base';
import { COLLECTIONS } from '../utils/constants';

const COL = COLLECTIONS.CATEGORIES;

export function getCategories() {
  // Unfiltered single-field `orderBy('name')` + bounded limit, cached for 5 min
  // because category names change very rarely.
  return queryOnce(COL, [], {
    orderBy: ['name', 'asc'],
    limit: 200,
    cache: true,
    ttl: 300000,
    cacheKey: ['categories'],
  });
}

export async function ensureDefaultCategories() {
  const existing = await getCategories();
  if (existing.length > 0) return existing;
  return [];
}
