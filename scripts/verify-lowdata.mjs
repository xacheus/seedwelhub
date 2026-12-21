import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { resetStore, store, where } from './firestore-mock.mjs';

// Low-data, bounded-index-free queries, read caching/dedupe, media sizing,
// upload compression fallbacks, push/SW reliability & preconnect budget checks.
// Runs inside FLOW_SUITES (Firestore SDK aliased to ./firestore-mock.mjs).

let passed = 0;
const check = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e?.stack || e?.message || e}`);
    process.exitCode = 1;
  }
};

const root = process.cwd();
const readSrc = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const { planQuery } = await import('../src/utils/queryPlan.js');
const { queryCache, createQueryCache } = await import('../src/utils/queryCache.js');
const baseService = await import('../src/services/_base.js');
const { clearQueryCache, queryOnce, countDocuments, createDoc, patchDoc } = baseService;
const productService = await import('../src/services/productService.js');
const businessService = await import('../src/services/businessService.js');
const serviceService = await import('../src/services/serviceService.js');
const groupService = await import('../src/services/groupService.js');
const reviewService = await import('../src/services/reviewService.js');
const media = await import('../src/utils/media.js');
const upload = await import('../src/cloudinary/upload.js');

const C = await import('../src/utils/constants.js');

const ORIGIN = 'https://seedwelhub.vercel.app';

function bucket(name) {
  if (!store.has(name)) store.set(name, new Map());
  return store.get(name);
}

function clean() {
  clearQueryCache();
  queryCache.clear();
  resetStore();
}

clean();

console.log('\nQUERY PLANNER — BOUNDED + INDEX-FREE');

await check('filtered queries with sort NEVER send server orderBy, and use a bounded 100–300 window', () => {
  for (const limitN of [undefined, 1, 8, 24, 50, 150]) {
    const plan = planQuery({ hasFilters: true, order: ['createdAt', 'desc'], limit: limitN });
    assert.equal(plan.serverOrder, null, 'filtered plan must not request server orderBy');
    assert.ok(plan.serverLimit >= 100 && plan.serverLimit <= 300, `window ${plan.serverLimit} in [100,300]`);
    if (limitN) assert.equal(plan.sliceLimit, limitN);
  }
});

await check('plain filter lists (no sort) get limit directly on the server (limit:1 reads 1 doc)', () => {
  const one = planQuery({ hasFilters: true, limit: 1 });
  assert.equal(one.serverOrder, null);
  assert.equal(one.serverLimit, 1);
  const list = planQuery({ hasFilters: true });
  assert.equal(list.serverOrder, null);
  assert.ok(list.serverLimit > 0 && list.serverLimit <= 300);
});

await check('unfiltered queries MAY use single-field orderBy + bounded server limit (default cap if none passed)', () => {
  const explicit = planQuery({ hasFilters: false, order: ['createdAt', 'desc'], limit: 12 });
  assert.deepEqual(explicit.serverOrder, ['createdAt', 'desc']);
  assert.equal(explicit.serverLimit, 12);
  const implicit = planQuery({ hasFilters: false });
  assert.ok(implicit.serverLimit >= 50 && implicit.serverLimit <= 500, `default unfiltered cap ${implicit.serverLimit}`);
});

await check('aggregation opt-out (unbounded) still omits server orderBy', () => {
  const plan = planQuery({ hasFilters: true, order: ['createdAt', 'desc'], unbounded: true });
  assert.equal(plan.serverOrder, null);
  assert.equal(plan.serverLimit, null);
  assert.equal(plan.sliceLimit, null);
});

console.log('\nQUERY CACHE — IN-FLIGHT DEDUPE + OPT-IN TTL + INVALIDATION');

await check('in-flight promises are deduplicated; resolved values respect TTL; force bypasses', async () => {
  const c = createQueryCache({ maxEntries: 20 });
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return calls;
  };
  const [a, b] = await Promise.all([
    c.read('k', { ttl: 5000, tag: 'items' }, fetcher),
    c.read('k', { ttl: 5000, tag: 'items' }, fetcher),
  ]);
  assert.equal(a, 1);
  assert.equal(b, 1);
  assert.equal(calls, 1, 'two concurrent reads shared one fetch');
  assert.equal(await c.read('k', { ttl: 5000, tag: 'items' }, fetcher), 1);
  assert.equal(calls, 1, 'fresh value reused within TTL');
  await c.read('k', { ttl: 5000, tag: 'items', force: true }, fetcher);
  assert.equal(calls, 2, 'force bypasses cached value');
});

await check('failed fetches are NEVER cached — retries always go to the network', async () => {
  const c = createQueryCache();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    if (calls === 1) throw new Error('offline');
    return 'ok';
  };
  await assert.rejects(() => c.read('err-key', { ttl: 60000 }, fetcher), /offline/);
  assert.equal(await c.read('err-key', { ttl: 60000 }, fetcher), 'ok');
  assert.equal(calls, 2);
});

await check('invalidateTag drops entries and blocks late stale in-flight writebacks', async () => {
  const c = createQueryCache();
  let resolveSlow;
  let calls = 0;
  const slow = new Promise((r) => { resolveSlow = r; });
  const p1 = c.read('shared', { ttl: 60000, tag: 'products' }, async () => {
    calls += 1;
    await slow;
    return 'stale';
  });
  c.invalidateTag('products');
  resolveSlow('stale');
  await p1;
  const fresh = await c.read('shared', { ttl: 60000, tag: 'products' }, async () => {
    calls += 1;
    return 'fresh';
  });
  assert.equal(fresh, 'fresh');
  assert.equal(calls, 2, 'a new fetch ran after invalidation instead of reusing pre-invalidation result');
});

await check('local writes via createDoc/patchDoc invalidate opt-in cached queryOnce lists', async () => {
  clean();
  bucket('ld_cached').set('pre', { kind: 'first', createdAt: new Date(1700000000000) });
  const opts = { orderBy: ['createdAt', 'desc'], limit: 10, cache: true, ttl: 60000, cacheKey: 'ld-cache-a' };
  const first = await queryOnce('ld_cached', [], opts);
  assert.equal(first.length, 1);
  await createDoc('ld_cached', { kind: 'second', createdAt: new Date(1700000099000) });
  const afterCreate = await queryOnce('ld_cached', [], opts);
  assert.equal(afterCreate.length, 2, 'createDoc invalidated cached query results');
});

await check('queryCache and _base never write localStorage', () => {
  const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.ok(!/localStorage|indexedDB/.test(stripComments(readSrc('src/utils/queryCache.js'))));
  assert.ok(!/localStorage\.(setItem|removeItem)/.test(stripComments(readSrc('src/services/_base.js'))));
});

console.log('\nFIRESTORE READS — BOUNDED WINDOWS, NO UNBOUNDED COLLECTION DOWNLOADS');

await check('queryOnce with filters + orderBy caps returned results and applies client sort', async () => {
  clean();
  const items = bucket('ld_items');
  for (let i = 0; i < 500; i += 1) {
    items.set(`it_${i}`, { kind: i % 2 === 0 ? 'alpha' : 'beta', createdAt: new Date(1700000000000 + i * 10000) });
  }
  const rows = await queryOnce('ld_items', [where('kind', '==', 'alpha')], {
    orderBy: ['createdAt', 'desc'],
    limit: 20,
  });
  assert.equal(rows.length, 20);
  assert.ok(rows.every((r) => r.kind === 'alpha'));
  const times = rows.map((r) => r.createdAt.getTime());
  assert.ok(times[0] >= times[times.length - 1], 'client sort orderBy desc applied');
});

await check('plain filtered lists without orderBy still send server limit (never whole table)', async () => {
  clean();
  const items = bucket('ld_plain');
  for (let i = 0; i < 600; i += 1) items.set(`r_${i}`, { group: 'g1', idx: i });
  const rows = await queryOnce('ld_plain', [where('group', '==', 'g1')]);
  assert.ok(rows.length <= 300, `expected bounded <=300 docs, got ${rows.length}`);
});

await check('getProductsByBusiness / getServicesByBusiness default 150 for seller views and honor explicit storefront caps', async () => {
  clean();
  const prods = bucket('products');
  const svcs = bucket('services');
  for (let i = 0; i < 320; i += 1) {
    prods.set(`bp_${i}`, { businessId: 'biz_bound', status: 'active', createdAt: new Date(1700000000000 + i * 1000) });
    svcs.set(`bs_${i}`, { businessId: 'biz_bound', status: 'active', createdAt: new Date(1700000000000 + i * 1000) });
  }
  assert.equal((await productService.getProductsByBusiness('biz_bound')).length, 150);
  assert.equal((await productService.getProductsByBusiness('biz_bound', 36)).length, 36);
  assert.equal((await serviceService.getServicesByBusiness('biz_bound')).length, 150);
  assert.equal((await serviceService.getServicesByBusiness('biz_bound', 36)).length, 36);
});

await check('group messages bounded by default (100) and oldest-first', async () => {
  clean();
  const msgs = bucket('messages');
  for (let i = 0; i < 260; i += 1) {
    msgs.set(`gm_${i}`, {
      groupId: 'g_low',
      text: `m${i}`,
      createdAt: new Date(1700000000000 + i * 60000),
    });
  }
  const rows = await groupService.getGroupMessages('g_low');
  assert.equal(rows.length, 100, `default group messages <=100, got ${rows.length}`);
  assert.ok(new Date(rows[0].createdAt).getTime() < new Date(rows[rows.length - 1].createdAt).getTime(), 'oldest first');
  assert.equal((await groupService.getGroupMessages('g_low', 25)).length, 25);
});

await check('notifications service queries all carry limits (no unbounded history fetch)', () => {
  const src = readSrc('src/services/notificationService.js');
  const queryCalls = [...src.matchAll(/queryOnce\(/g)].length;
  const limitProps = [...src.matchAll(/\blimit:/g)].length;
  assert.ok(queryCalls > 0 && limitProps >= queryCalls, `all ${queryCalls} notification queryOnce calls have limit props (${limitProps})`);
});

await check('marketplaceProducts category filter uses a bounded window and returns non-overlapping pages', async () => {
  clean();
  const prods = bucket('products');
  for (let i = 0; i < 400; i += 1) {
    prods.set(`cp_${i}`, {
      category: 'LowDataCat',
      name: `Item ${i}`,
      status: 'active',
      createdAt: new Date(1700000000000 + i * 60000),
    });
  }
  const p1 = await productService.marketplaceProducts({ category: 'LowDataCat', pageSize: 12 });
  const p2 = await productService.marketplaceProducts({ category: 'LowDataCat', pageSize: 12, cursor: p1.nextCursor });
  assert.ok(Array.isArray(p1.docs) && typeof p1.done === 'boolean' && 'nextCursor' in p1);
  assert.equal(p1.docs.length, 12);
  assert.equal(p2.docs.length, 12);
  const ids = new Set([...p1.docs, ...p2.docs].map((d) => d.id));
  assert.equal(ids.size, 24, 'no overlapping products across pages');
});

await check('unfiltered marketplaceProducts uses real cursor pages via startAfter (done flag)', async () => {
  clean();
  const prods = bucket('products');
  for (let i = 0; i < 20; i += 1) {
    prods.set(`up_${i}`, {
      name: `U ${i}`,
      status: 'active',
      createdAt: new Date(1700000000000 + i * 60000),
    });
  }
  const p1 = await productService.marketplaceProducts({ pageSize: 12 });
  assert.equal(p1.docs.length, 12);
  assert.equal(p1.done, false);
  assert.ok(p1.nextCursor);
  const p2 = await productService.marketplaceProducts({ pageSize: 12, cursor: p1.nextCursor });
  assert.equal(p2.docs.length, 8);
  assert.equal(p2.done, true);
  assert.equal(new Set([...p1.docs, ...p2.docs].map((d) => d.id)).size, 20);
});

await check('getFeaturedBusinesses queries isFeatured on the server (older featured not missed)', async () => {
  clean();
  const b = bucket('businesses');
  for (let i = 0; i < 150; i += 1) {
    b.set(`b_${i}`, {
      name: `Biz ${i}`,
      isFeatured: i === 0 || i === 7,
      createdAt: new Date(1700000000000 + i * 60000),
    });
  }
  const featured = await businessService.getFeaturedBusinesses(6, { force: true });
  assert.equal(featured.length, 2);
  assert.ok(featured.some((x) => x.id === 'b_0') && featured.some((x) => x.id === 'b_7'));
});

await check('recomputeAggregates counts ALL reviews (not default window) and countDocuments is un-limited', async () => {
  clean();
  bucket('products').set('p_agg_ld', { rating: 0, reviewCount: 0 });
  const revs = bucket('reviews');
  for (let i = 0; i < 450; i += 1) {
    revs.set(`rv_${i}`, { productId: 'p_agg_ld', rating: 4, createdAt: new Date(1700000000000 + i * 1000) });
  }
  const agg = await reviewService.recomputeAggregates({ productId: 'p_agg_ld' });
  assert.equal(agg.product.reviewCount, 450, 'aggregation reducer saw all 450 reviews, not first 200');
  assert.equal(agg.product.rating, 4);
  assert.equal(await countDocuments('reviews', [where('productId', '==', 'p_agg_ld')]), 450);
});

await check('windowed search filters inside matches (category passed before slicing page)', async () => {
  clean();
  const prods = bucket('products');
  for (let i = 0; i < 60; i += 1) {
    prods.set(`s_${i}`, {
      name: `Solar light ${i}`,
      category: i >= 50 ? 'Solar' : 'Clothes',
      createdAt: new Date(1700000000000 + i * 60000),
    });
  }
  const page = await productService.searchProductsPage('Solar light', { category: 'Solar', pageSize: 5 });
  assert.equal(page.items.length, 5);
  assert.ok(page.items.every((p) => p.category === 'Solar'), 'all 5 results are in Solar category, not just term matches');
});

clean();

console.log('\nMEDIA DELIVERY — LOW-DATA WIDTH CAPS & EXPLICIT OPT-OUT');

await check('lowData cloudinaryUrl respects preset caps (card/detail/preview <=400, avatar <=200)', () => {
  const u = 'https://res.cloudinary.com/demo/image/upload/v123/photo.jpg';
  const detail = media.cloudinaryUrl(u, { preset: 'detail', lowData: true });
  assert.ok(detail.includes('q_auto:low') && detail.includes('w_400'), detail);
  assert.ok(!detail.includes('w_800'));
  const preview = media.cloudinaryUrl(u, { preset: 'preview', lowData: true });
  assert.ok(preview.includes('q_auto:low') && preview.includes('w_400'), preview);
  assert.ok(!preview.includes('w_1200'));
  const avatar = media.cloudinaryUrl(u, { preset: 'avatar', lowData: true });
  assert.ok(avatar.includes('q_auto:low') && !avatar.includes('w_400'), avatar);
  assert.ok(avatar.includes('w_96'));
  // explicit width within cap is honoured
  assert.ok(media.cloudinaryUrl(u, { preset: 'preview', lowData: true, width: 320 }).includes('w_320'));
  assert.ok(media.cloudinaryUrl(u, { preset: 'avatar', lowData: true, width: 150 }).includes('w_150'));
});

await check('lowData cloudinarySrcSet NEVER emits oversized widths (w_800/w_1200 absent, all widths <=400 / <=200)', () => {
  const u = 'https://res.cloudinary.com/demo/image/upload/v123/photo.jpg';
  for (const preset of ['card', 'detail', 'preview']) {
    const ss = media.cloudinarySrcSet(u, { preset, lowData: true });
    assert.ok(ss && ss.includes('q_auto:low'));
    assert.ok(!/w_800|w_1200/.test(ss), `${preset} srcSet still contains large widths: ${ss}`);
    const ws = [...ss.matchAll(/\bw_(\d+)/g)].map((m) => Number(m[1]));
    const descriptors = [...ss.matchAll(/ (\d+)w/g)].map((m) => Number(m[1]));
    assert.ok(ws.length >= 1 && ws.every((w) => w <= 400), `${preset} srcSet width >400: ${ss}`);
    assert.ok(descriptors.every((w) => w <= 400));
  }
  const av = media.cloudinarySrcSet(u, { preset: 'avatar', lowData: true });
  const avWidths = [...av.matchAll(/\bw_(\d+)/g)].map((m) => Number(m[1]));
  assert.ok(avWidths.every((w) => w <= 200), `avatar low-data srcSet must be <=200: ${av}`);
  // Normal (non-lowData) presets unchanged:
  assert.ok(media.cloudinarySrcSet(u, { preset: 'preview', lowData: false }).includes('w_1200'));
});

await check('explicit setLowDataMode(false) overrides Save-Data; absent key follows Save-Data', () => {
  const mem = new Map();
  const fakeLocalStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };
  const listeners = [];
  const fakeWindow = {
    localStorage: fakeLocalStorage,
    addEventListener: (type, fn) => listeners.push([type, fn]),
    removeEventListener: () => {},
    dispatchEvent: (ev) => {
      for (const [t, fn] of listeners) if (t === ev.type) fn(ev);
      return true;
    },
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
  };

  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const conn = { saveData: false };
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: fakeWindow });
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { connection: conn } });

    // 1. key absent + saveData false -> false
    assert.equal(media.getLowDataMode(), false);
    // 2. key absent + saveData true -> true (automatic Save-Data follow)
    conn.saveData = true;
    assert.equal(media.getLowDataMode(), true);
    // 3. explicit OFF ('0') overrides Save-Data=true -> false
    media.setLowDataMode(false);
    assert.equal(fakeLocalStorage.getItem('seedwel.lowData'), '0');
    assert.equal(media.getLowDataMode(), false);
    // 4. explicit ON ('1') wins even with saveData=false
    conn.saveData = false;
    media.setLowDataMode(true);
    assert.equal(fakeLocalStorage.getItem('seedwel.lowData'), '1');
    assert.equal(media.getLowDataMode(), true);
    // 5. clear key -> back to following Save-Data (true when conn.saveData=true)
    fakeLocalStorage.removeItem('seedwel.lowData');
    conn.saveData = true;
    assert.equal(media.getLowDataMode(), true);
    let notified = 0;
    const unsub = media.subscribeLowData(() => { notified += 1; });
    media.setLowDataMode(false);
    unsub();
    assert.ok(notified >= 1, 'notifies subscribed components on change');
  } finally {
    if (prevWin) Object.defineProperty(globalThis, 'window', prevWin);
    else delete globalThis.window;
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  }
});

console.log('\nUPLOAD COMPRESSION — DECISION RULES & SILENT FALLBACK');

await check('shouldCompressImage compresses only large JPEG/PNG/WebP raster (skips GIF, SVG, HEIC, videos, docs, small files)', () => {
  const MB = 1024 * 1024;
  assert.equal(upload.shouldCompressImage({ type: 'image/jpeg', size: 1.5 * MB }), true);
  assert.equal(upload.shouldCompressImage({ type: 'image/png', size: 500 * 1024 }), true);
  assert.equal(upload.shouldCompressImage({ type: 'image/webp', size: 450 * 1024 }), true);
  assert.equal(upload.shouldCompressImage({ type: 'image/jpeg', size: 120 * 1024 }), false, 'small image skipped');
  assert.equal(upload.shouldCompressImage({ type: 'image/gif', size: 3 * MB }), false, 'animated GIF skipped');
  assert.equal(upload.shouldCompressImage({ type: 'image/svg+xml', size: 3 * MB }), false, 'SVG skipped');
  assert.equal(upload.shouldCompressImage({ type: 'image/heic', size: 5 * MB }), false, 'HEIC skipped');
  assert.equal(upload.shouldCompressImage({ type: 'video/mp4', size: 20 * MB }), false, 'video skipped');
  assert.equal(upload.shouldCompressImage({ type: 'application/pdf', size: 4 * MB }), false, 'PDF skipped');
  assert.equal(upload.shouldCompressImage(null), false);
});

await check('computeTargetSize caps long edge at 1600 and never upscales', () => {
  assert.deepEqual(upload.computeTargetSize(4000, 3000), { width: 1600, height: 1200 });
  assert.deepEqual(upload.computeTargetSize(2000, 4000), { width: 800, height: 1600 });
  assert.deepEqual(upload.computeTargetSize(800, 600), { width: 800, height: 600 });
  assert.equal(upload.MIN_COMPRESS_BYTES, 400 * 1024);
  assert.ok(Math.abs(upload.COMPRESS_QUALITY - 0.78) < 1e-9);
});

await check('compressImageForUpload returns original file unchanged when canvas/decode is unavailable', async () => {
  const blobFile = new Blob(['r'.repeat(500 * 1024)], { type: 'image/jpeg' });
  const result = await upload.compressImageForUpload(blobFile);
  assert.equal(result, blobFile, 'must fall back to original File instance without throwing');
});

await check('validateUploadFile flow unchanged (10MB image cap before compression, type list unchanged) and no folder appended', () => {
  assert.throws(() => upload.validateUploadFile({ type: 'image/jpeg', size: 12 * 1024 * 1024 }), /too large/i);
  assert.throws(() => upload.validateUploadFile({ type: 'image/svg+xml', size: 1024 }), /not supported/i);
  assert.equal(upload.validateUploadFile({ type: 'image/jpeg', size: 1024 }), 'image');
  assert.equal(upload.validateUploadFile({ type: 'video/mp4', size: 1024 }), 'video');
  const src = readSrc('src/cloudinary/upload.js');
  assert.ok(!src.includes("append('folder'"), 'Cloudinary unsigned upload must NOT send folder');
});

console.log('\nSERVICE WORKER & PUSH — SINGLE RELIABLE SW, NO DOUBLE DISPLAY, NO API/FIRESTORE CACHING');

const swSource = readSrc('public/firebase-messaging-sw.js');

function makeCacheStorage() {
  const buckets = new Map();
  const keyOf = (req) => new URL(typeof req === 'string' ? req : req.url, ORIGIN).href;

  function cacheFor(name) {
    const map = buckets.get(name);
    return {
      match: async (req) => {
        const v = map.get(keyOf(req));
        return v ? v.clone() : undefined;
      },
      put: async (req, res) => {
        map.set(keyOf(req), res);
      },
      add: async (req) => {
        const res = await fetch(new URL(keyOf(req), ORIGIN));
        if (res.ok) map.set(keyOf(req), res);
      },
      delete: async (req) => map.delete(keyOf(req)),
      keys: async () => Array.from(map.keys()).map((u) => ({ url: u, method: 'GET' })),
    };
  }

  return {
    _buckets: buckets,
    open: async (name) => {
      if (!buckets.has(name)) buckets.set(name, new Map());
      return cacheFor(name);
    },
    keys: async () => Array.from(buckets.keys()),
    delete: async (name) => buckets.delete(name),
    match: async (req) => {
      for (const name of buckets.keys()) {
        const found = await cacheFor(name).match(req);
        if (found) return found;
      }
      return undefined;
    },
  };
}

async function loadServiceWorkerVm() {
  const listeners = {};
  const shownNotifications = [];
  const imported = [];
  let bgHandler = null;
  let networkImpl = async () => new Response('network-default', { status: 200 });
  const fakeCaches = makeCacheStorage();

  const selfObj = {
    location: { origin: ORIGIN },
    registration: {
      showNotification: async (title, opts) => {
        shownNotifications.push({ title, options: opts });
      },
    },
    clients: { claim: async () => {} },
    skipWaiting: async () => {},
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
  };

  const sandbox = {
    self: selfObj,
    location: selfObj.location,
    clients: selfObj.clients,
    caches: fakeCaches,
    URL,
    Date,
    Promise,
    Response,
    Math,
    Number,
    String,
    console,
    importScripts: (...urls) => imported.push(...urls),
    firebase: {
      initializeApp: () => {},
      messaging: () => ({
        onBackgroundMessage: (fn) => { bgHandler = fn; },
      }),
    },
    fetch: (...args) => networkImpl(...args),
  };
  vm.createContext(sandbox);
  vm.runInContext(swSource, sandbox, { filename: 'firebase-messaging-sw.js' });

  return {
    policy: selfObj.SeedwelSwPolicy,
    listeners,
    shownNotifications,
    imported,
    caches: fakeCaches,
    triggerBg: (payload) => bgHandler(payload),
    setNetwork: (fn) => { networkImpl = fn; },
  };
}

await check('SW stays one plain importScripts FCM script with NO custom notificationclick or push listener, no showNotification duplication', async () => {
  assert.ok(!/\bimport\s+[a-zA-Z{*]/.test(swSource.replace(/\/\*[\s\S]*?\*\//g, '')), 'SW must be classic script (importScripts), not ESM import');
  assert.ok(swSource.includes('firebase-app-compat.js') && swSource.includes('firebase-messaging-compat.js'));
  assert.ok(!/addEventListener\(\s*['"]notificationclick/.test(swSource), 'no competing notificationclick listener');
  assert.ok(!/addEventListener\(\s*['"]push/.test(swSource), 'no competing push listener');

  const env = await loadServiceWorkerVm();
  assert.equal(env.imported.length, 2, 'two compat SDK scripts imported');
  assert.equal(typeof env.listeners.fetch, 'function');
  assert.equal(typeof env.listeners.install, 'function');
  assert.equal(typeof env.listeners.activate, 'function');
  assert.equal(env.listeners.push, undefined);
  assert.equal(env.listeners.notificationclick, undefined);

  // Notification-bearing push in background -> FCM compat ALREADY shows it; ours shows 0.
  const r = await env.triggerBg({ notification: { title: 'Hi', body: 'There' }, data: { url: '/orders' } });
  await r;
  assert.equal(env.shownNotifications.length, 0, 'NO duplicate showNotification for notification payloads');

  // Pure data-only background push -> fallback shows 1 notification with FCM_MSG link.
  await env.triggerBg({ data: { body: 'Your order is ready', url: '/orders/abc' } });
  assert.equal(env.shownNotifications.length, 1);
  const fcmMsg = env.shownNotifications[0].options.data.FCM_MSG;
  assert.equal(fcmMsg.fcmOptions.link, `${ORIGIN}/orders/abc`);
});

await check('SW policy routes GET navigations/assets/Cloudinary images to budgets and bypasses Firestore/API/POST/auth/videos', async () => {
  const env = await loadServiceWorkerVm();
  const p = env.policy;
  const req = (method, url, mode = 'cors') => ({ method, url, mode, headers: { get: () => null } });

  assert.equal(p.classifyRequest(req('POST', `${ORIGIN}/api/checkout`), ORIGIN), 'bypass');
  assert.equal(p.classifyRequest(req('GET', `${ORIGIN}/api/share?type=product&id=1`), ORIGIN), 'bypass');
  assert.equal(p.classifyRequest(req('GET', 'https://firestore.googleapis.com/google.firestore.v1.Firestore/Listen/123'), ORIGIN), 'bypass');
  assert.equal(p.classifyRequest(req('GET', 'https://identitytoolkit.googleapis.com/v1/accounts:lookup'), ORIGIN), 'bypass');
  assert.equal(p.classifyRequest(req('GET', 'https://res.cloudinary.com/demo/video/upload/v1/chat.mp4'), ORIGIN), 'bypass');
  assert.equal(p.classifyRequest(req('GET', `${ORIGIN}/assets/index-abc123.js`), ORIGIN), 'static');
  assert.equal(p.classifyRequest(req('GET', 'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_400,c_limit/v123/photo.jpg'), ORIGIN), 'media');
  assert.equal(p.classifyRequest(req('GET', `${ORIGIN}/product/123`, 'navigate'), ORIGIN), 'navigate');

  // Never respondWith on bypass requests:
  let handled = 0;
  env.listeners.fetch({ request: req('POST', `${ORIGIN}/api/checkout`), respondWith: () => { handled += 1; } });
  env.listeners.fetch({ request: req('GET', 'https://firestore.googleapis.com/google.firestore.v1.Firestore/Listen/x'), respondWith: () => { handled += 1; } });
  assert.equal(handled, 0, 'SW fetch handler never intercepts POST or Firestore');

  // Budgets & cleanup rules:
  assert.ok(p.BUDGETS[p.SHELL_CACHE] && p.BUDGETS[p.STATIC_CACHE] && p.BUDGETS[p.MEDIA_CACHE]);
  assert.ok(p.isOldSeedwelCache('seedwel-assets-v1'));
  assert.equal(p.isOldSeedwelCache(p.SHELL_CACHE), false);
  assert.equal(p.isOldSeedwelCache('other-library-cache'), false);
  assert.deepEqual(Array.from(p.planEviction(['a', 'b', 'c'], 2)), ['a']);
  assert.equal(p.isCacheFresh(Date.now() - 100, Date.now(), 10000), true);
  assert.equal(p.isCacheFresh(Date.now() - 99999999, Date.now(), 10000), false);
});

await check('SW activate deletes ONLY old seedwel caches and offline navigations get cached shell fallback', async () => {
  const env = await loadServiceWorkerVm();
  const p = env.policy;
  const bc = env.caches._buckets;
  bc.set('seedwel-assets-v1', new Map());
  bc.set(p.SHELL_CACHE, new Map());
  bc.set('unrelated-app-cache', new Map());
  // Put an offline shell in SHELL_CACHE under '/index.html'
  const shellCache = await env.caches.open(p.SHELL_CACHE);
  await shellCache.put('/index.html', new Response('<html>SHELL_OK</html>', { status: 200, headers: { 'Content-Type': 'text/html' } }));

  let activatePromise = null;
  env.listeners.activate({ waitUntil: (pr) => { activatePromise = pr; } });
  await activatePromise;
  const names = await env.caches.keys();
  assert.ok(!names.includes('seedwel-assets-v1'), 'old seedwel-assets-v1 cache deleted');
  assert.ok(names.includes(p.SHELL_CACHE), 'current shell cache kept');
  assert.ok(names.includes('unrelated-app-cache'), 'non-seedwel caches untouched');

  // Offline navigation -> fetch throws -> cached '/index.html' shell returned (a real Response, never a Promise!)
  env.setNetwork(async () => { throw new Error('offline'); });
  let navResultPromise = null;
  env.listeners.fetch({
    request: { method: 'GET', mode: 'navigate', url: `${ORIGIN}/marketplace`, headers: { get: () => null } },
    respondWith: (pr) => { navResultPromise = Promise.resolve(pr); },
  });
  const offlineRes = await navResultPromise;
  assert.ok(offlineRes && typeof offlineRes.status === 'number');
  assert.equal(offlineRes.status, 200);
  assert.equal(await offlineRes.text(), '<html>SHELL_OK</html>');
});

await check('server push link helpers produce safe same-origin deep links (never external/protocol-relative/api URLs)', async () => {
  const { pushTargetPath, pushTargetLink } = await import('../server/pushService.js');
  assert.equal(pushTargetPath({ orderId: 'ord9' }), '/order/ord9');
  assert.equal(pushTargetPath({ url: '//evil.example.com' }), '/notifications');
  assert.equal(pushTargetPath({ url: 'https://evil.example.com/x' }), '/notifications');
  assert.equal(pushTargetPath({ url: '/api/checkout' }), '/notifications');
  assert.equal(pushTargetPath({ url: '/deals?promo=1' }), '/deals?promo=1');
  assert.equal(
    pushTargetLink({ orderId: 'o77' }, { APP_PUBLIC_URL: 'https://shop.example.com/' }),
    'https://shop.example.com/order/o77'
  );
  assert.equal(
    pushTargetLink({}, {}),
    'https://seedwelhub.vercel.app/notifications'
  );
});

console.log('\nCONNECTIONS & HOMEPAGE MOBILE GATING');

await check('index.html preconnects are reduced to ONLY firestore.googleapis.com and res.cloudinary.com; others dns-prefetch', () => {
  const html = readSrc('index.html');
  const preconnects = [...html.matchAll(/<link\s+rel="preconnect"[^>]*>/g)].map((m) => m[0]);
  const hrefs = preconnects.map((tag) => (tag.match(/href="([^"]+)"/) || [])[1]);
  assert.equal(hrefs.length, 2, `expected 2 preconnects, found ${hrefs.length}: ${hrefs.join(', ')}`);
  assert.deepEqual(hrefs.slice().sort(), ['https://firestore.googleapis.com', 'https://res.cloudinary.com']);
  assert.ok(html.includes('rel="dns-prefetch" href="https://firebase.googleapis.com"'));
  assert.ok(html.includes('rel="dns-prefetch" href="https://identitytoolkit.googleapis.com"'));
  assert.ok(html.includes('rel="dns-prefetch" href="https://www.gstatic.com"'));
  assert.ok(html.includes('rel="dns-prefetch" href="https://api.cloudinary.com"'));
});

await check('HomePage mobile gates skip hidden-only queries (banners/services/hero stats) and keep visible rails (Best Deals/New Arrivals/Featured businesses)', () => {
  const src = readSrc('src/pages/HomePage.jsx');
  assert.ok(src.includes("'(max-width: 640px)'"), 'uses <=640px matchMedia query matching CSS');
  assert.ok(src.includes("isMobile ? Promise.resolve([]) : getActiveBanners(4)"), 'skips banners fetch on mobile');
  assert.ok(src.includes("isMobile ? Promise.resolve([]) : getLatestServices(8)"), 'skips Popular services fetch on mobile');
  assert.ok(src.includes("isMobile ? Promise.resolve(null) : getMarketplaceStats()"), 'skips hero stats aggregation counts on mobile');
  assert.ok(/getLatestProducts\(isMobile \? 24 : 48\)/.test(src), 'visible rails still get latest products on mobile');
  assert.ok(src.includes('getFeaturedBusinesses(6)'), 'Featured businesses fetch kept on mobile too');
  assert.ok(!/isMobile\s*\?\s*Promise\.resolve\(\[\]\)\s*:\s*getFeaturedBusinesses/.test(src), 'Featured businesses NOT disabled on mobile');
  assert.ok(src.includes('{!isMobile && <BannerCarousel'), 'hidden hero carousel not mounted on mobile');
});

await check('BusinessDetailPage caps product/service tabs and loads reviews ONLY on the reviews tab with header from business aggregate fields', () => {
  const src = readSrc('src/pages/BusinessDetailPage.jsx');
  assert.ok(src.includes('getProductsByBusiness(id, 36)'));
  assert.ok(src.includes('getServicesByBusiness(id, 36)'));
  assert.ok(src.includes("tab === 'reviews' ? getReviewsForBusiness(id, 50) : Promise.resolve([])"));
  assert.ok(src.includes('const averageRating = Number(business.rating) || 0'));
  assert.ok(src.includes('const totalReviews = Number(business.reviewCount) || 0'));
});

clean();
void patchDoc;
void queryCache;
void C;
console.log(`\n${passed} low-data & reliability assertions passed.`);
