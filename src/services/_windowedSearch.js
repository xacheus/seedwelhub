// Windowed search helper — loaded on demand by searchProductsPage /
// searchServicesPage / searchBusinessesPage so windowed search code is NOT part
// of the initial eager JavaScript bundle (saves ~2.4 KB of JS on first paint).
import { col } from './_base';
import { query, getDocs, orderBy, limit, startAfter } from '../firebase/firestore';
import { queryCache } from '../utils/queryCache';

function windowCursorToken(cursor) {
  if (cursor === null || cursor === undefined) return '__start__';
  if (typeof cursor === 'object' && cursor.id) return `doc:${cursor.id}`;
  return `val:${String(cursor)}`;
}

const SEARCH_WINDOW_SIZE = 50;

export async function windowedSearch(
  name,
  matches,
  {
    cursor = null,
    pageSize = 12,
    maxScan = 300,
    order = ['createdAt', 'desc'],
    cache = true,
    cacheTtl = 20000,
    force = false,
  } = {}
) {
  const target = Math.max(1, Math.floor(Number(pageSize) || 12));
  const rawBudget = Number(maxScan);
  const budget = Number.isFinite(rawBudget) && rawBudget > 0 ? Math.floor(rawBudget) : 300;
  const ord = Array.isArray(order) && order[0] ? order : ['createdAt', 'desc'];
  const field = ord[0];
  const dir = ord[1] === 'asc' ? 'asc' : 'desc';

  const items = [];
  let scanned = 0;
  let exhausted = false;
  let lastCursor = cursor !== undefined ? cursor : null;

  while (items.length < target && scanned < budget && !exhausted) {
    const winLimit = Math.min(SEARCH_WINDOW_SIZE, budget - scanned);
    const startCursor = lastCursor;

    const fetchWindow = async () => {
      const clauses = [orderBy(field, dir), limit(winLimit)];
      if (startCursor !== null && startCursor !== undefined) {
        clauses.push(startAfter(startCursor));
      }
      const snap = await getDocs(query(col(name), ...clauses));
      const snaps = snap.docs || [];
      return {
        snaps,
        docs: snaps.map((d) => ({ id: d.id, ...d.data() })),
      };
    };

    const win = cache
      ? await queryCache.read(
          `win:${name}:${windowCursorToken(startCursor)}:${winLimit}:${field}:${dir}`,
          { ttl: cacheTtl, tag: name, force },
          fetchWindow
        )
      : await fetchWindow();

    const docs = win.docs || [];
    const snaps = win.snaps || [];
    scanned += docs.length;
    if (docs.length < winLimit) exhausted = true;

    let stoppedEarly = false;
    for (let i = 0; i < docs.length; i += 1) {
      if (matches(docs[i])) {
        items.push(docs[i]);
        if (snaps[i]) lastCursor = snaps[i];
        if (items.length >= target) {
          stoppedEarly = true;
          break;
        }
      }
    }

    if (!stoppedEarly && snaps.length) {
      // Whole window consumed — resume after its last document.
      lastCursor = snaps[snaps.length - 1];
    }

    if (!docs.length) exhausted = true;
  }

  return {
    items,
    nextCursor: lastCursor !== null && lastCursor !== undefined ? lastCursor : cursor,
    done: exhausted && items.length < target,
    scanned,
  };
}
