// Marketplace pagination helper (`pageQuery`), kept separate from `_base.js` so
// only routes/services that page product lists import it.
import { col } from './_base';
import { query, getDocs, orderBy, limit, startAfter } from '../firebase/firestore';
import { queryCache } from '../utils/queryCache';
import { timestampMillis } from '../utils/format';

function normalizeOrderBy(option) {
  if (!option) return null;
  const [field, dir] = Array.isArray(option) ? option : [option, 'desc'];
  return [field, dir === 'asc' ? 'asc' : 'desc'];
}

function sortWindow(docs, field, direction) {
  const multiplier = direction === 'asc' ? 1 : -1;
  const timeField = String(field).endsWith('At') || String(field).endsWith('Date');
  return [...docs].sort((a, b) => {
    const av = a?.[field];
    const bv = b?.[field];
    if (timeField) return (timestampMillis(av) - timestampMillis(bv)) * multiplier;
    if (av === bv) return 0;
    if (av === null || av === undefined) return -multiplier;
    if (bv === null || bv === undefined) return multiplier;
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * multiplier;
    return (av < bv ? -1 : 1) * multiplier;
  });
}

// Pagination returning `{ docs, nextCursor, done }`.
// - Unfiltered: real key-set pagination (`orderBy` + `limit(pageSize)` +
//   `startAfter`) on an automatic single-field index — reads ~pageSize docs/page.
// - Filtered: bounded window (`where` + `limit(windowLimit)` on server, NO
//   `orderBy`) sorted locally over that bounded window and paged by numeric
//   offset. When `cacheKey` is provided the bounded window is reused briefly so
//   "Load more" pages through it without re-downloading it from Firestore.
export async function pageQuery(name, constraints = [], options = {}) {
  const filters = Array.isArray(constraints) ? constraints : [];
  const order = normalizeOrderBy(options.orderBy) || ['createdAt', 'desc'];
  const pageSize = Math.min(100, Math.max(1, Math.floor(Number(options.pageSize) || 12)));
  const cursor = options.cursor || null;
  const ref = col(name);

  if (!filters.length) {
    const all = [orderBy(order[0], order[1]), limit(pageSize)];
    const q = cursor ? query(ref, ...all, startAfter(cursor)) : query(ref, ...all);
    const snap = await getDocs(q);
    const docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    return {
      docs,
      nextCursor: snap.docs.length === pageSize ? snap.docs[snap.docs.length - 1] : null,
      done: snap.docs.length < pageSize,
    };
  }

  const requestedWindow = Math.floor(Number(options.window) || 0);
  const windowLimit = Math.min(
    300,
    Math.max(pageSize, requestedWindow > 0 ? requestedWindow : Math.max(120, pageSize * 10))
  );

  const fetchWindow = async () => {
    const snap = await getDocs(query(ref, ...filters, limit(windowLimit)));
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  };
  const raw = options.cacheKey !== undefined
    ? await queryCache.read(
        `pq:${name}:${typeof options.cacheKey === 'string' ? options.cacheKey : JSON.stringify(options.cacheKey)}:${windowLimit}`,
        { ttl: options.ttl || 15000, tag: name, force: options.force === true },
        fetchWindow
      )
    : await fetchWindow();

  const sorted = sortWindow(raw, order[0], order[1]);
  const offset = typeof cursor === 'number' && cursor > 0 ? cursor : 0;
  const page = sorted.slice(offset, offset + pageSize);
  const next = offset + page.length;
  return {
    docs: page,
    nextCursor: page.length > 0 && next < sorted.length ? next : null,
    done: next >= sorted.length,
  };
}
