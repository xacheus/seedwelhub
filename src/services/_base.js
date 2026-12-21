import {
  collection,
  doc,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs,
  getCountFromServer,
  query,
  orderBy,
  limit,
  serverTimestamp,
  onSnapshot,
} from '../firebase/firestore';
import { db } from '../firebase/firestore';
import { timestampMillis } from '../utils/format';
import { planQuery, planSubscription } from '../utils/queryPlan';
import { queryCache } from '../utils/queryCache';

// Shared helpers used by the per-entity services so Firestore access stays in
// one place instead of being scattered through components.
//
// IMPORTANT — bounded + index-free querying:
// 1. We NEVER download a whole collection or whole category to sort/slice on a
//    phone, and we NEVER combine `where` filters with an extra-field server
//    `orderBy` that would require an un-deployed composite index (which fails in
//    real Firestore with `failed-precondition`).
// 2. Unfiltered reads use single-field `orderBy` + server `limit` (covered by
//    Firestore's automatic single-field indexes).
// 3. Filtered reads run on the server with `where` + `limit(window)` ONLY (no
//    server `orderBy` alongside `where`), over a bounded window (~100–300 docs,
//    ~100 default for sorted slices; `limit(N)` directly when no sort is asked),
//    then sort with `timestampMillis` and slice locally. This window is a
//    bounded window of matches — documented as such, never whole-collection.
// 4. Public read helpers opt into `queryOnce` TTL caching (`cache: true` +
//    primitive `cacheKey`) or `windowedSearch`'s short-lived raw window cache.
//    Reads NEVER cache failures, bypass on `force`, and local writes through
//    `createDoc`/`saveDoc`/`patchDoc`/`removeDoc` invalidate that collection.
//    Exact totals use `countDocuments` (aggregation `getCountFromServer` with NO
//    `limit`).

export function col(name) {
  return collection(db, name);
}

export function docRef(name, id) {
  return doc(db, name, id);
}

// Firestore aggregation counts return exact totals without downloading
// documents. Deliberately UN-`limit`ed (limits would shrink the counted count).
export async function countDocuments(name, constraints = []) {
  const ref = col(name);
  const target = constraints.length ? query(ref, ...constraints) : ref;
  const snapshot = await getCountFromServer(target);
  return Number(snapshot.data()?.count) || 0;
}

export function subCol(name, docId, subName) {
  return collection(db, name, docId, subName);
}

export function colRef(name, ...segments) {
  return collection(db, name, ...segments);
}

function normalizeOrderBy(option) {
  if (!option) return null;
  const [field, dir] = Array.isArray(option) ? option : [option, 'desc'];
  return [field, dir === 'asc' ? 'asc' : 'desc'];
}

// Orders documents client-side via timestampMillis for time fields (Firestore
// Timestamps, serialized {seconds,nanoseconds}, Dates, epoch ms, ISO strings)
// and plain comparable values for non-time fields (e.g. category `name`).
function sortDocs(docs, field, direction) {
  const multiplier = direction === 'asc' ? 1 : -1;
  const timeField = String(field).endsWith('At') || String(field).endsWith('Date');
  return [...docs].sort((a, b) => {
    const av = a?.[field];
    const bv = b?.[field];
    if (timeField) {
      return (timestampMillis(av) - timestampMillis(bv)) * multiplier;
    }
    if (av === bv) return 0;
    if (av === null || av === undefined) return -multiplier;
    if (bv === null || bv === undefined) return multiplier;
    if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * multiplier;
    return (av < bv ? -1 : 1) * multiplier;
  });
}

export function invalidateCollection(name) {
  queryCache.invalidateTag(name);
  if (name === 'products' || name === 'businesses' || name === 'services') {
    queryCache.invalidateTag('marketplace-stats');
  }
}

export function clearQueryCache() {
  queryCache.clear();
  inFlightReads.clear();
}

export async function createDoc(name, data, id = null) {
  const payload = { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
  let result;
  if (id) {
    await setDoc(docRef(name, id), payload);
    result = { id, ...payload };
  } else {
    const ref = await addDoc(col(name), payload);
    result = { id: ref.id, ...payload };
  }
  invalidateCollection(name);
  return result;
}

// Unconditional in-flight dedupe: concurrent identical reads share ONE
// Firestore request, and the entry is ALWAYS removed on settle (never a
// lasting cache). Safe alongside tests that mutate mock stores directly.
const inFlightReads = new Map();
const constraintIds = new WeakMap();
let nextConstraintId = 1;

function constraintToken(value, depth = 0) {
  if (value === null || value === undefined) return String(value);
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return JSON.stringify(value);
  if (t !== 'object') return String(value);
  if (value instanceof Date) return `date:${value.getTime()}`;
  if (typeof value.toMillis === 'function' && !('__c' in value)) {
    try {
      return `ms:${value.toMillis()}`;
    } catch {
      // fall through to identity token
    }
  }
  if (value.__c === 'where') {
    return `w:${value.field}:${value.op}:${constraintToken(value.value, depth + 1)}`;
  }
  if (Array.isArray(value)) {
    if (depth > 4) return `arr:${value.length}`;
    return `[${value.map((v) => constraintToken(v, depth + 1)).join(',')}]`;
  }
  if (!constraintIds.has(value)) constraintIds.set(value, nextConstraintId++);
  return `ref:${constraintIds.get(value)}`;
}

function readKey(name, constraints, options, plan) {
  if (options.cacheKey !== undefined) return `explicit:${String(options.cacheKey)}`;
  const parts = constraints.map((c) => constraintToken(c)).sort();
  const ord = options.orderBy ? String(options.orderBy) : 'none';
  return `${name}|${parts.join(',')}|${ord}|${plan.serverLimit}|${options.limit || 0}|${options.unbounded ? 'u' : ''}`;
}

function dedupeInFlight(key, fetcher) {
  const running = inFlightReads.get(key);
  if (running) return running;
  const p = Promise.resolve()
    .then(fetcher)
    .finally(() => {
      if (inFlightReads.get(key) === p) inFlightReads.delete(key);
    });
  inFlightReads.set(key, p);
  return p;
}

export function getById(name, id) {
  if (id === null || id === undefined) return Promise.resolve(null);
  return dedupeInFlight(`get:${name}:${id}`, async () => {
    const snap = await getDoc(docRef(name, id));
    if (!snap.exists()) return null;
    return { id: snap.id, ...snap.data() };
  });
}

export async function saveDoc(name, id, data) {
  const payload = { ...data, updatedAt: serverTimestamp() };
  await setDoc(docRef(name, id), payload, { merge: true });
  invalidateCollection(name);
  return { id, ...payload };
}

export async function patchDoc(name, id, data) {
  const payload = { ...data, updatedAt: serverTimestamp() };
  await updateDoc(docRef(name, id), payload);
  invalidateCollection(name);
  return { id, ...payload };
}

export async function removeDoc(name, id) {
  await deleteDoc(docRef(name, id));
  invalidateCollection(name);
  return id;
}

export async function queryOnce(name, constraints = [], options = {}) {
  const filters = Array.isArray(constraints) ? constraints : [];
  const order = normalizeOrderBy(options.orderBy);
  const plan = planQuery({
    hasFilters: filters.length > 0,
    order,
    limit: options.limit,
    window: options.window ?? options.scanLimit ?? null,
    unbounded: options.unbounded === true,
    defaultLimit: options.defaultLimit || undefined,
  });

  const ref = col(name);
  const fetcher = async () => {
    // `plan.serverOrder` is only non-null for UNFILTERED queries (single-field
    // index). Filtered queries never send `orderBy` to the server, so they need
    // zero composite indexes and are still server-bounded via `limit`.
    const serverClauses = [...filters];
    if (plan.serverOrder) {
      serverClauses.push(orderBy(plan.serverOrder[0], plan.serverOrder[1]));
    }
    if (plan.serverLimit != null) {
      serverClauses.push(limit(plan.serverLimit));
    }

    const snap = await getDocs(query(ref, ...serverClauses));
    let docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (plan.clientSort) {
      docs = sortDocs(docs, plan.clientSort[0], plan.clientSort[1]);
    }
    if (plan.sliceLimit) {
      docs = options.tail === true ? docs.slice(-plan.sliceLimit) : docs.slice(0, plan.sliceLimit);
    }
    return docs;
  };

  const canCache = options.cache === true || options.ttl != null;
  const forceFresh = options.force === true || options.refresh === true;
  if (!canCache) {
    if (forceFresh) return fetcher();
    return dedupeInFlight(`q:${name}:${readKey(name, filters, options, plan)}`, fetcher);
  }

  const cacheId = readKey(name, filters, { ...options, orderBy: order }, plan);
  return queryCache.read(
    `qo:${name}:${cacheId}`,
    {
      ttl: options.ttl ?? 30000,
      tag: name,
      force: forceFresh,
    },
    fetcher
  );
}

export async function listAll(name, options = {}) {
  return queryOnce(name, options.where || [], options);
}

// Realtime subscription bounded on the server with `limit` (no server orderBy
// next to filters -> index-free; callers pass limit with equality filters and
// we sort client-side). Uses (query, next, error) callback form so it works in
// both the real SDK and the test mock.
export function subscribe(name, constraints = [], { onData, onError, orderBy: orderOpt = null, limit: limitOpt = null } = {}) {
  const plan = planSubscription({ limit: limitOpt });
  const order = normalizeOrderBy(orderOpt);
  const serverClauses = [...(constraints || []), limit(plan.serverLimit)];
  const q = query(col(name), ...serverClauses);

  const handleNext = (s) => {
    let docs = (s?.docs || []).map((d) => ({ id: d.id, ...d.data() }));
    if (order) docs = sortDocs(docs, order[0], order[1]);
    if (plan.sliceLimit) docs = docs.slice(0, plan.sliceLimit);
    if (onData) onData(docs);
  };
  const handleError = (err) => {
    if (onError) onError(err);
  };

  try {
    return onSnapshot(q, handleNext, handleError);
  } catch (err) {
    handleError(err);
    return () => {};
  }
}

export function subscribeDoc(name, id, { onData, onError }) {
  try {
    return onSnapshot(
      docRef(name, id),
      (s) => onData(s.exists() ? { id: s.id, ...s.data() } : null),
      onError
    );
  } catch (err) {
    if (onError) onError(err);
    return () => {};
  }
}
