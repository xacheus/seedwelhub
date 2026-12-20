// ---------------------------------------------------------------------------
// Website reliability probe — repeated availability/latency checks against the
// deployed site (or any target URL).
//
// Usage (needs internet access; run from CI, a cron box, or any workstation):
//
//   node scripts/reliability-check.mjs
//   node scripts/reliability-check.mjs --url https://seedwelhub.vercel.app --runs 5
//   node scripts/reliability-check.mjs --deep        # include ?deep=1 health
//
// What it checks (repeatedly — reliability is about consistency):
//   • the homepage and a deep SPA route answer 200 HTML every time
//   • /api/health answers 200 JSON every time
//   • API endpoints return *appropriate* responses (401/405 JSON is healthy
//     for auth-only/POST-only endpoints; HTML or 5xx is NOT)
//   • /share/… rewrite resolves to the share endpoint, not a 500
//   • latency min / median / max per probe
//
// Exit code 0 when every repeat is healthy, 1 when anything failed — so it can
// gate CI or trigger an alert. It prints NO secrets and reads NO private data.
// ---------------------------------------------------------------------------

const args = process.argv.slice(2);
const readArg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const hasFlag = (name) => args.includes(`--${name}`);

const BASE = String(readArg('url', 'https://seedwelhub.vercel.app')).replace(/\/$/, '');
const RUNS = Math.max(1, Math.min(20, Number(readArg('runs', 3)) || 3));
const DEEP = hasFlag('deep');
const SLOW_MS = 3000;

// name, path, expectation: 'html' | 'json' | 'json-or-404'
const PROBES = [
  { name: 'homepage', path: '/', expect: 'html' },
  { name: 'deep SPA route', path: '/marketplace', expect: 'html' },
  { name: 'product route shell', path: '/product/health-probe', expect: 'html' },
  { name: 'health', path: '/api/health', expect: 'json' },
  ...(DEEP ? [{ name: 'health deep', path: '/api/health?deep=1', expect: 'json' }] : []),
  { name: 'payment-methods (auth)', path: '/api/payment-methods?businessId=x', expect: 'json', okStatuses: [200, 401, 404] },
  { name: 'checkout (POST only)', path: '/api/checkout', expect: 'json', okStatuses: [405] },
  { name: 'notify (POST only)', path: '/api/notify', expect: 'json', okStatuses: [405] },
  { name: 'share rewrite', path: '/share/product/probe', expect: 'html-or-json', okStatuses: [200, 404] },
];

const latency = (ms) => `${Math.round(ms)}ms`;
const percentile = (arr, p) => {
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};

async function probe({ name, path, expect, okStatuses = [200] }) {
  const url = `${BASE}${path}`;
  const times = [];
  const statuses = [];
  const problems = [];
  for (let run = 0; run < RUNS; run += 1) {
    const started = Date.now();
    try {
      const res = await fetch(url, {
        redirect: 'follow',
        headers: { accept: expect.startsWith('json') ? 'application/json' : 'text/html' },
        signal: AbortSignal.timeout(15_000),
      });
      times.push(Date.now() - started);
      statuses.push(res.status);
      const type = res.headers.get('content-type') || '';
      const body = await res.text();
      const isJson = type.includes('json');
      const isHtml = type.includes('html');
      if (!okStatuses.includes(res.status)) {
        problems.push(`run ${run + 1}: unexpected HTTP ${res.status}`);
      }
      if (expect === 'html' && !isHtml) problems.push(`run ${run + 1}: expected HTML, got ${type || 'no content-type'}`);
      if (expect === 'json' && !isJson) problems.push(`run ${run + 1}: expected JSON, got ${type || 'no content-type'}`);
      if (expect === 'html-or-json' && !isJson && !isHtml) problems.push(`run ${run + 1}: expected HTML or JSON, got ${type || 'none'}`);
      // API endpoints must never answer with the SPA shell (rewrite leak).
      if (path.startsWith('/api/') && isHtml) problems.push(`run ${run + 1}: /api answered with HTML (rewrite leak)`);
      if (isJson && path === '/api/health') {
        try {
          const parsed = JSON.parse(body);
          if (parsed.ok !== true) problems.push(`run ${run + 1}: health reports ${parsed.status}`);
        } catch {
          problems.push(`run ${run + 1}: health returned unparseable JSON`);
        }
      }
    } catch (error) {
      times.push(Date.now() - started);
      statuses.push('ERR');
      problems.push(`run ${run + 1}: ${error?.name || 'error'} ${String(error?.message || '').slice(0, 80)}`);
    }
  }
  return { name, path, times, statuses, problems };
}

const results = [];
for (const spec of PROBES) {
  // eslint-disable-next-line no-await-in-loop
  results.push(await probe(spec));
}

let failed = 0;
console.log(`\nReliability probe — ${BASE}  (${RUNS} run(s) per probe)`);
console.log('═'.repeat(72));
for (const r of results) {
  const ok = r.problems.length === 0 && !r.statuses.includes('ERR');
  if (!ok) failed += 1;
  const codes = [...new Set(r.statuses)].join(',');
  const line = [
    ok ? '✓' : '✗',
    r.name.padEnd(24),
    r.path.padEnd(36),
    `min ${latency(Math.min(...r.times))}`.padEnd(10),
    `p50 ${latency(percentile(r.times, 50))}`.padEnd(10),
    `max ${latency(Math.max(...r.times))}`.padEnd(10),
    `[${codes}]`,
  ].join(' ');
  console.log(line);
  const slow = Math.max(...r.times) > SLOW_MS;
  if (slow) console.log(`    ⚠ slow: max latency exceeds ${SLOW_MS}ms`);
  for (const problem of r.problems) console.log(`    ✗ ${problem}`);
}
console.log('═'.repeat(72));
console.log(failed === 0 ? 'All probes healthy.' : `${failed} probe(s) unhealthy.`);
process.exitCode = failed === 0 ? 0 : 1;
