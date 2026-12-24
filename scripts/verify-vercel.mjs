import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// ---------------------------------------------------------------------------
// Deployment & reliability configuration checks.
//
// Static + handler-level assertions for the things that make the deployed site
// reliable: SPA routing that cannot swallow /api, cache headers that keep
// private data out of caches while versioned assets stay immutable, a health
// endpoint that leaks nothing, outbound fetches that can never hang a
// serverless function, and email/chat links that point at routes which exist.
// ---------------------------------------------------------------------------

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const vercel = JSON.parse(await readFile('vercel.json', 'utf8'));
const appSource = await readFile('src/App.jsx', 'utf8');
const emailSource = await readFile('server/eventEmail.js', 'utf8');
const chatSource = await readFile('src/utils/chat.js', 'utf8');

console.log('\nVERCEL CONFIGURATION');

await check('framework/build/output match the Vite app', () => {
  assert.equal(vercel.framework, 'vite');
  assert.equal(vercel.buildCommand, 'npm run build');
  assert.equal(vercel.outputDirectory, 'dist');
});

await check('password-reset email has time for Firestore and the Brevo timeout', () => {
  assert.equal(vercel.functions['api/send-reset-code.js']?.maxDuration, 15);
});

await check('SPA fallback can never capture /api routes', () => {
  const spa = vercel.rewrites.find((r) => r.destination === '/index.html');
  assert.ok(spa, 'SPA rewrite missing');
  assert.match(spa.source, /\(\?!api\/\)/, 'SPA rewrite must exclude /api/*');
});

await check('API responses are never publicly cached', () => {
  const apiHeaders = vercel.headers.find((h) => h.source === '/api/(.*)');
  assert.ok(apiHeaders, 'missing /api header block');
  const cache = apiHeaders.headers.find((h) => h.key === 'Cache-Control');
  assert.match(cache.value, /no-store/);
  assert.match(cache.value, /private/);
});

await check('index.html is revalidated; versioned assets are immutable', () => {
  const html = vercel.headers.find((h) => h.source === '/index.html');
  assert.match(html.headers.find((h) => h.key === 'Cache-Control').value, /no-cache/);
  const assets = vercel.headers.find((h) => h.source === '/assets/(.*)');
  assert.match(assets.headers.find((h) => h.key === 'Cache-Control').value, /immutable/);
});

await check('security headers cover every route', () => {
  const all = vercel.headers.find((h) => h.source === '/(.*)');
  const keys = all.headers.map((h) => h.key);
  for (const key of ['X-Content-Type-Options', 'Referrer-Policy', 'X-Frame-Options', 'Strict-Transport-Security']) {
    assert.ok(keys.includes(key), `missing header ${key}`);
  }
});

await check('Node version is pinned consistently (.nvmrc + engines)', async () => {
  const nvmrc = (await readFile('.nvmrc', 'utf8')).trim();
  const pkg = JSON.parse(await readFile('package.json', 'utf8'));
  assert.ok(nvmrc, '.nvmrc empty');
  assert.match(pkg.engines.node, new RegExp(`^>=?${nvmrc}`), 'engines.node must agree with .nvmrc');
});

console.log('\nHEALTH ENDPOINT');

const health = (await import('../api/health.js')).default;

const invoke = async ({ method = 'GET', query = {} } = {}) => {
  const result = { headers: {}, body: null, statusCode: 0 };
  const response = {
    setHeader: (k, v) => { result.headers[k] = v; },
    end: (payload) => { result.body = JSON.parse(payload); },
    get statusCode() { return result.statusCode; },
    set statusCode(v) { result.statusCode = v; },
  };
  await health({ method, query, headers: {} }, response);
  return result;
};

await check('GET /api/health answers 200 with a secret-free status body', async () => {
  const res = await invoke();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.checks.api, 'ok');
  assert.ok(['configured', 'not-configured'].includes(res.body.checks.firebaseAdmin));
  const serialised = JSON.stringify(res.body);
  assert.ok(!/private_key|apiKey|AIza|BEGIN.*PRIVATE|client_email/i.test(serialised), 'response must not leak credentials');
  assert.equal(res.headers['Cache-Control'], 'no-store');
});

await check('deep mode reports Firestore status and degrades to 503 on failure', async () => {
  const res = await invoke({ query: { deep: '1' } });
  // Either healthy (200 / firestore ok) or degraded (503) — never a crash.
  assert.ok([200, 503].includes(res.statusCode));
  assert.ok(['ok', 'error', 'skipped'].includes(res.body.checks.firestore));
  assert.ok(typeof res.body.uptimeSeconds === 'number');
});

await check('non-GET methods are refused', async () => {
  const res = await invoke({ method: 'POST' });
  assert.equal(res.statusCode, 405);
});

console.log('\nAPI HANDLERS ANSWER ON EVERY PATH');

await check('every api function exports a handler and answers on every path', async () => {
  const { readdir } = await import('node:fs/promises');
  const files = (await readdir('api')).filter((f) => f.endsWith('.js'));
  assert.ok(files.length >= 7, 'expected the api surface to be present');
  for (const file of files) {
    const source = await readFile(`api/${file}`, 'utf8');
    assert.match(source, /export default async function handler/, `${file}: missing default handler`);
    // share.js serves HTML share cards (its job); everything else answers JSON.
    if (file !== 'share.js') {
      assert.match(source, /sendJson/, `${file}: must answer via sendJson`);
    } else {
      assert.match(source, /\.(end|send)\(/, 'share.js: must always end the response');
    }
    assert.match(source, /try\s*{[\s\S]*}\s*catch/, `${file}: must catch failures and still respond`);
  }
});

console.log('\nOUTBOUND REQUESTS CANNOT HANG A FUNCTION');

await check('Brevo and FCM fetches are time-boxed', async () => {
  const brevo = await readFile('server/brevo.js', 'utf8');
  const push = await readFile('server/pushService.js', 'utf8');
  assert.match(brevo, /AbortSignal\.timeout/, 'brevo fetch must have a timeout');
  assert.match(push, /AbortSignal\.timeout/, 'FCM/OAuth fetches must have timeouts');
});

console.log('\nLINK BUILDERS MATCH REAL ROUTES');

await check('email + chat links only use routes defined in the router', async () => {
  const email = emailSource;
  const chat = chatSource;
  const routes = [...appSource.matchAll(/path="([^"]+)"/g)].map((m) => m[1]);
  // Extract the static prefix of every link('...') / href builder target.
  const linkTargets = [
    ...[...email.matchAll(/link\(`?([^`)]+)`?\)/g)].map((m) => m[1]),
    ...[...chat.matchAll(/`\/(product|order|quotation)\//g)].map((m) => `/${m[1]}/:id`),
  ];
  for (const target of linkTargets) {
    const normalised = target
      .replace(/\$\{[^}]+\}/g, 'x')
      .replace(/\/x$/, '/:id')
      .replace(/\/x/, '/');
    const matched = routes.some((route) => {
      const pattern = `^${route.replace(/:[^/]+/g, '[^/]+').replace(/\*/g, '.*')}$`;
      return new RegExp(pattern).test(normalised) || route === normalised;
    });
    assert.ok(matched, `link target "${target}" (${normalised}) matches no route in App.jsx`);
  }
  // Regression: the previously broken shapes must never come back.
  assert.ok(!email.includes('/orders/'), 'email links must use /order/:id');
  assert.ok(!email.includes('/documents/'), 'email links must use /invoices and /quotations');
});

await check('chat context cards link to the real detail routes', async () => {
  assert.ok(!chatSource.includes('`/products/${'), 'product cards must use /product/:id');
  assert.ok(!chatSource.includes('`/orders/${'), 'order cards must use /order/:id');
});

console.log('\nSTALE-DEPLOYMENT RECOVERY');

await check('ErrorBoundary recognises chunk-load failures and reloads', async () => {
  const source = await readFile('src/components/ErrorBoundary.jsx', 'utf8');
  assert.match(source, /location\.reload\(\)/);
  assert.match(source, /Failed to fetch dynamically imported module/);
  assert.match(source, /Loading chunk/);
  let mod = null;
  try {
    mod = await import('../src/components/ErrorBoundary.jsx');
  } catch {
    // Plain-node contexts cannot load .jsx; the Vite runner (npm run verify) can.
    mod = null;
  }
  if (mod?.isChunkLoadError) {
    assert.equal(mod.isChunkLoadError({ message: 'Failed to fetch dynamically imported module: /assets/x.js' }), true);
    assert.equal(mod.isChunkLoadError({ message: 'Loading chunk 123 failed' }), true);
    assert.equal(mod.isChunkLoadError({ message: 'Cannot read properties of undefined' }), false);
  }
});

console.log(`\n${passed} assertions passed.`);
