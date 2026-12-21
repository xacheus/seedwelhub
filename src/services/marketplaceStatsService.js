import { countDocuments } from './_base';
import { queryCache } from '../utils/queryCache';
import { COLLECTIONS } from '../utils/constants';

/**
 * Fetch accurate, public marketplace totals via Firestore aggregation counts
 * (no document downloads, never `limit`ed). Briefly cached in memory (30s) and
 * de-duplicated in flight so navigating between Home and other surfaces does
 * not fire three count aggregations every time; local writes to products,
 * businesses or services invalidate this cached total immediately.
 */
export function getMarketplaceStats() {
  return queryCache.read(
    'marketplace-stats',
    { ttl: 30000, tag: 'marketplace-stats' },
    async () => {
      const [products, businesses, services] = await Promise.all([
        countDocuments(COLLECTIONS.PRODUCTS),
        countDocuments(COLLECTIONS.BUSINESSES),
        countDocuments(COLLECTIONS.SERVICES),
      ]);
      return { products, businesses, services };
    }
  );
}
