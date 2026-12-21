// Pure query planner — decides which work happens on Firestore's server versus
// locally, keeping every query BOTH bounded and index-free (no composite index
// needed unless one is already deployed).
//
// Safe Firestore query shapes:
//   (a) No `where` filters  -> single-field `orderBy` + server `limit` (default
//       Firestore indexes cover single-field orderBy automatically).
//   (b) Filtered (`where`)  -> `where` constraints + server `limit(window)` with
//       NO server `orderBy` on another field, then local sort + local slice.
//       `window` defaults to ~100–300 documents. This is a BOUNDED WINDOW of
//       matching documents (when `where` has an inequality like `endAt > now`,
//       Firestore's implicit single-field order returns soonest-ending first);
//       it is NOT guaranteed to be the global newest N across an entire
//       unbounded collection — documented in README/docs.
//   (c) Plain filter list (no sort requested) -> `where` + server `limit`
//       directly (limit: 1 existence checks read ONE document).

export const DEFAULT_UNFILTERED_LIMIT = 200;
export const MAX_UNFILTERED_LIMIT = 500;
export const DEFAULT_FILTER_WINDOW = 200;
export const MIN_SORT_WINDOW = 100;
export const MAX_FILTER_WINDOW = 300;

function positiveInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

export function planQuery({
  hasFilters = false,
  order = null,
  limit = null,
  window = null,
  unbounded = false,
  defaultLimit = DEFAULT_UNFILTERED_LIMIT,
} = {}) {
  const requestedLimit = positiveInt(limit);
  const explicitWindow = positiveInt(window);
  const ord =
    Array.isArray(order) && order[0]
      ? [order[0], order[1] === 'asc' ? 'asc' : 'desc']
      : null;

  if (!hasFilters) {
    const serverLimit = Math.min(
      MAX_UNFILTERED_LIMIT,
      requestedLimit || positiveInt(defaultLimit) || DEFAULT_UNFILTERED_LIMIT
    );
    return {
      hasFilters: false,
      serverLimit,
      serverOrder: ord, // single-field orderBy on unfiltered queries is index-free
      clientSort: null,
      sliceLimit: null,
    };
  }

  // Filtered queries NEVER attach an extra-field `orderBy` on the server (that
  // would require a composite index on `where` field + orderBy field).
  // Explicit `unbounded: true` is ONLY used by genuine aggregation reducers
  // (review `recomputeAggregates` averaging all ratings of one product).
  if (unbounded) {
    return {
      hasFilters: true,
      serverLimit: null,
      serverOrder: null,
      clientSort: ord,
      sliceLimit: null,
    };
  }

  if (!ord) {
    const rawWindow = explicitWindow || requestedLimit || DEFAULT_FILTER_WINDOW;
    const serverLimit = explicitWindow
      ? Math.min(10000, explicitWindow)
      : Math.min(MAX_FILTER_WINDOW, Math.max(1, rawWindow));
    return {
      hasFilters: true,
      serverLimit,
      serverOrder: null,
      clientSort: null,
      sliceLimit: null,
    };
  }

  let serverLimit;
  if (explicitWindow) {
    // Explicit window is honored (capped generously so bulk admin/test reads
    // like getMessages(id, 10000) still receive what they explicitly asked for).
    serverLimit = Math.min(10000, Math.max(requestedLimit || 1, explicitWindow));
  } else if (requestedLimit) {
    serverLimit = Math.min(
      MAX_FILTER_WINDOW,
      Math.max(requestedLimit, requestedLimit * 3, MIN_SORT_WINDOW)
    );
  } else {
    serverLimit = DEFAULT_FILTER_WINDOW;
  }

  return {
    hasFilters: true,
    serverLimit,
    serverOrder: null,
    clientSort: ord,
    sliceLimit: requestedLimit,
  };
}

export function planSubscription({ limit = null } = {}) {
  const requested = positiveInt(limit);
  return {
    serverLimit: Math.min(MAX_FILTER_WINDOW, Math.max(100, requested || DEFAULT_FILTER_WINDOW)),
    sliceLimit: requested ? Math.min(MAX_FILTER_WINDOW, requested) : null,
  };
}
