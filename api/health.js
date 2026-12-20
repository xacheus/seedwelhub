// GET /api/health — lightweight reliability probe.
//
// Answers "is the site + API + (optionally) Firestore alive?" without exposing
// any secret, credential, environment value or private data. Designed for
// cheap uptime monitors (one request, no document downloads):
//
//   GET /api/health           → 200 { ok, status, checks, ts }   (always safe/fast)
//   GET /api/health?deep=1    → adds a tiny Firestore liveness check;
//                               503 when the deep check fails so monitors
//                               can alert on real outages.
//
// `checks` values are status words and booleans only — never configuration.

import { sendJson, applyCors } from '../server/apiUtils.js';
import { resolveCorsOrigin } from '../server/settings.js';
import { isAdminConfigured, getAdminDb } from '../server/firebaseAdmin.js';

const STARTED_AT = Date.now();

export default async function handler(request, response) {
  applyCors(request, response, resolveCorsOrigin);
  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {});
    return;
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { ok: false, error: 'method-not-allowed' });
    return;
  }

  // Health responses are never cached by intermediaries.
  response.setHeader('Cache-Control', 'no-store');

  const deep = String(request.query?.deep || '') === '1';
  const checks = {
    api: 'ok',
    firebaseAdmin: 'unknown',
    firestore: deep ? 'skipped' : 'not-checked',
  };

  checks.firebaseAdmin = isAdminConfigured() ? 'configured' : 'not-configured';

  let healthy = true;
  if (deep) {
    try {
      const db = getAdminDb();
      const snap = await db.collection('products').limit(1).get();
      checks.firestore = snap ? 'ok' : 'error';
    } catch {
      checks.firestore = 'error';
      healthy = false;
    }
  }

  const body = {
    ok: healthy,
    status: healthy ? 'healthy' : 'degraded',
    checks,
    uptimeSeconds: Math.round((Date.now() - STARTED_AT) / 1000),
    ts: new Date().toISOString(),
  };
  sendJson(response, healthy ? 200 : 503, body);
}
