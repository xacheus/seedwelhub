// Short-TTL, pure in-memory query cache with in-flight promise deduplication.
//
// Zero browser storage (no localStorage / IndexedDB writes of our own), zero
// Firestore SDK imports and zero window dependencies, so it works identically in
// the browser, SSR/static tests and Node verification scripts.
//
// Guarantees:
//   • Fresh values are reused within their TTL (repeat visits to rails/tabs).
//   • Concurrent callers for the same key share ONE in-flight Promise instead of
//     firing duplicate network requests.
//   • Rejected fetches are never cached (a later retry always hits the network).
//   • `invalidateTag` removes both settled values AND pending in-flight entries
//     from future lookups; an in-flight read that started before a local write
//     cannot write its stale result back over newer data once invalidated.

export function createQueryCache({ maxEntries = 160 } = {}) {
  const entries = new Map();
  const capacity = Math.max(1, Math.floor(Number(maxEntries) || 160));

  function touch(key, entry) {
    if (entries.get(key) === entry) {
      entries.delete(key);
      entries.set(key, entry);
    }
  }

  function trim() {
    while (entries.size > capacity) {
      const oldestKey = entries.keys().next().value;
      entries.delete(oldestKey);
    }
  }

  function get(key, now = Date.now()) {
    const entry = entries.get(key);
    if (!entry || entry.promise || !(entry.expiresAt > now)) return undefined;
    return entry.value;
  }

  function read(key, options = {}, fetcher) {
    // Also allow read(key, fetcher) with default options.
    if (typeof options === 'function') {
      fetcher = options;
      options = {};
    }
    const {
      ttl = 30000,
      tag = '',
      force = false,
      now = Date.now(),
    } = options || {};

    if (typeof fetcher !== 'function') {
      return Promise.reject(new Error('queryCache.read requires a fetcher function'));
    }

    if (!force) {
      const existing = entries.get(key);
      if (existing && existing.promise) {
        touch(key, existing);
        return existing.promise;
      }
      if (existing && existing.expiresAt > now) {
        touch(key, existing);
        return Promise.resolve(existing.value);
      }
    }

    entries.delete(key);
    let promise;
    promise = Promise.resolve()
      .then(() => fetcher())
      .then(
        (value) => {
          // Only publish into cache if this read is still the current entry
          // (i.e. it was not invalidated by a local write while in flight).
          if (entries.get(key)?.promise === promise) {
            const settled = { tag, value, expiresAt: now + Math.max(0, Number(ttl) || 0) };
            entries.delete(key);
            entries.set(key, settled);
            trim();
          }
          return value;
        },
        (error) => {
          // Never cache errors — retry must always go to Firestore.
          if (entries.get(key)?.promise === promise) entries.delete(key);
          throw error;
        }
      );

    entries.set(key, { tag, promise });
    trim();
    return promise;
  }

  function invalidateTag(tag) {
    for (const [key, entry] of entries) {
      if (entry.tag === tag) entries.delete(key);
    }
  }

  function invalidateWhere(predicate) {
    for (const [key, entry] of entries) {
      if (predicate(key, entry)) entries.delete(key);
    }
  }

  function clear() {
    entries.clear();
  }

  return {
    get,
    read,
    invalidateTag,
    invalidateWhere,
    clear,
    size: () => entries.size,
    keys: () => Array.from(entries.keys()),
  };
}

// Shared process-wide read cache used by the public marketplace read helpers.
export const queryCache = createQueryCache({ maxEntries: 180 });
