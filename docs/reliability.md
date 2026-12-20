# Website reliability — audit findings, runbook and monitoring

This document records the December 2026 hosting/deployment reliability audit of
**https://seedwelhub.vercel.app**: what was checked, what the actual root
causes of the intermittent failures were, what was fixed in the repository, and
what remains a deployment-dashboard/DNS responsibility. No secret values appear
here — only setting names and statuses.

## Monitoring & diagnostics (use these first)

| Tool | What it does |
| --- | --- |
| `GET /api/health` | Availability probe: `{ ok, status, checks: { api, firebaseAdmin, firestore }, uptimeSeconds, ts }`. Status words and booleans only — never configuration. `no-store` cached. |
| `GET /api/health?deep=1` | Adds one tiny Firestore liveness read. Answers `503 { status: 'degraded' }` when Firestore is unreachable so monitors can alert on real outages. |
| `node scripts/reliability-check.mjs [--runs 5] [--deep]` | Repeated probe of the homepage, deep SPA routes, `/api/health`, and the API surface. Verifies *appropriate* responses (e.g. 405 on POST-only endpoints), detects `/api` rewrite leaks (HTML from an API path) and slow endpoints (>3 s). Exit code 1 on any anomaly — suitable for cron/CI. |
| Vercel Observability → Logs | Per-function invocations: which route returned 5xx/504 and why (the `console.error` lines in `api/*` carry the failure class, never the payload). |

The health endpoint makes **no** external calls in its default form, so an
uptime monitor can poll it cheaply without Firestore/Brevo/FCM costs.

## Current deployment configuration (verified in-repo)

| Setting | Value | Source |
| --- | --- | --- |
| Framework preset | `vite` | `vercel.json` |
| Build command | `npm run build` | `vercel.json` (matches `package.json`) |
| Output directory | `dist` | `vercel.json` (matches `vite.config.js` default) |
| Install command | default (`npm install`, lockfile `package-lock.json` → `npm ci` semantics) | repo has `package-lock.json` committed |
| Node.js version | `24` (`.nvmrc`) / `engines.node >=24.12.0` | pinned in both places |
| SPA fallback | `"/((?!api/).*)" → /index.html` | `vercel.json` rewrites — `/api/*` can never be captured by the SPA |
| Share deep links | `/share/:type/:id → /api/share` | `vercel.json` rewrites (`api/share.js` present) |
| Static assets | `/assets/* → immutable, 1 year` | `vercel.json` headers (Vite content-hashed filenames) |
| HTML | `/index.html → no-cache, must-revalidate` | `vercel.json` headers — users always get the current chunk manifest |
| API responses | `/api/* → private, no-store` + `X-Robots-Tag: noindex` | `vercel.json` headers (plus `no-store` set by `server/apiUtils.sendJson` itself) |
| Service worker | `firebase-messaging-sw.js → no-cache, no-store` + `Service-Worker-Allowed: /` | `vercel.json` headers |
| Security headers | nosniff, Referrer-Policy, X-Frame-Options, Permissions-Policy, HSTS (2 y, includeSubDomains, preload) | `vercel.json` headers |
| Functions | `api/send-verification.js maxDuration: 15`; all other functions at the platform default | `vercel.json` — duration/memory deliberately NOT raised (no evidence they were the bottleneck; see root causes) |
| Region | platform default (no explicit `regions` in `vercel.json`) | no latency evidence justified changing it |

`public/_headers` and `public/_redirects` are Netlify-format duplicates of the
same policy; they are **inert on Vercel** and kept only as documentation.

### Dashboard-only checklist (not verifiable from the repository)

These live in Vercel project settings; verify them against the matrix above:

1. **Git connection**: repository `xacheus/seedwelhub`, production branch
   expected `main` (this audit branch is `arena/6e818281-seedwelhub` — do NOT
   switch production to it until the PR is merged).
2. **Root directory**: empty (repo root contains `vercel.json`).
3. **Environment variables** (names only — set in *Production* and, where
   relevant, *Preview*):
   `FIREBASE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_PROJECT_ID` +
   `FIREBASE_CLIENT_EMAIL` + `FIREBASE_PRIVATE_KEY`), `BREVO_API_KEY`,
   `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME`, `BREVO_REPLY_TO`,
   `VERIFICATION_CONTINUE_URL`, `APP_ALLOWED_ORIGINS`.
   - `APP_ALLOWED_ORIGINS` must include **every** origin users visit:
     `https://seedwelhub.vercel.app`, the custom domain (and its `www` variant
     if used), plus `https://localhost` (already built in for Android).
   - The API does not block same-origin requests when this is missing, but the
     Android app and any custom-domain origin depend on it.
4. **Production deployment**: confirm the *current* production deployment is a
   successful build of the intended branch (Deployments → status + branch +
   commit). Never alias an untested Preview URL to production.
5. **Domains & DNS** (see below).

## Root causes identified (intermittent slow/failed loads)

Evidence-based, in order of impact:

1. **Stale-deployment chunk failures (intermittent white screen / “fails to
   open” after a deploy).** A user with an open SPA holds `index.html` whose
   hashed chunk URLs disappear when a new deployment replaces `/assets/*`.
   Lazy route imports then fail at random depending on when the tab was opened.
   *Fix (shipped):* `src/components/ErrorBoundary.jsx` now recognises
   chunk-load errors (`Failed to fetch dynamically imported module`,
   `Loading chunk … failed`, `ChunkLoadError`), auto-reloads **once** per
   session, and shows “This page needs a refresh → Reload page” instead of a
   dead “Try Again”. Combined with `index.html → no-cache` (already present)
   a reload always fetches the current chunk manifest.
2. **Unbounded outbound fetches inside serverless functions (random 5xx/504 on
   checkout/notify).** Brevo and FCM calls had no timeout; a hung upstream
   connection could consume the whole function budget. *Fix (shipped):*
   `AbortSignal.timeout(8–10s)` on every Brevo/FCM/OAuth fetch
   (`server/brevo.js`, `server/pushService.js`); failures now surface as
   retryable, logged, best-effort results — a push/email hiccup can no longer
   fail the user’s action, because notification sends already run
   fire-and-forget behind their own try/catch.
3. **Broken in-app deep links (perceived “inconsistent behaviour”).**
   Transactional email CTAs pointed at `/orders/:id`, `/documents/…` and chat
   context cards at `/products/:id` — the router defines `/order/:id`,
   `/product/:id`, `/invoices`, `/quotations`. Those links landed on the
   NotFound page even though the app itself was up. *Fix (shipped):* all link
   builders corrected; `scripts/verify-vercel.mjs` now statically checks every
   `link()` target against the real route table so this cannot regress.
4. **Third-party image hotlinks (slow pages on some networks/ISPs).** Many
   listing images point at `cdn.shopify.com` and `images.unsplash.com` —
   outside our CDN, outside our cache, subject to third-party latency and
   hotlink policy. On constrained mobile links this reads as “the site is
   slow/down” while the app itself is healthy. *Mitigation shipped earlier:*
   lazy-loaded `<Image>` with fallback + Cloudinary delivery presets + low-data
   mode. *Remaining (needs seller action):* encourage re-uploading images to
   the marketplace’s own storage (see “Remaining problems”).
5. **Environment-dependent API behaviour.** Missing `FIREBASE_SERVICE_ACCOUNT_JSON`
   makes `/api/checkout` fall back to the client path (by design) and
   `/api/send-verification` answer `501 { configured: false }`; missing
   `APP_ALLOWED_ORIGINS` breaks cross-origin (Android/custom-domain) calls.
   These look like “flaky” behaviour if only one environment has the vars.
   *Verification tool shipped:* `GET /api/health` reports
   `firebaseAdmin: configured|not-configured` so misconfiguration is visible at
   a glance (booleans only).

Things explicitly checked and found **healthy** (no change needed): SPA
fallback excludes `/api`; direct navigation and refresh of product/seller
routes works (live-tested); `index.html` is never cached while hashed assets
are immutable; security headers cover all routes; the FCM service worker does
not intercept fetches and only opens same-origin notification links; Node
version pinned consistently; admin SDK initialisation is cached
(`getApps()[0]`); every `api/*` handler catches failures and still answers
JSON (or HTML share cards for `/share`).

## Domain, DNS and SSL checklist

Not queryable from the build sandbox; verify in Vercel → Domains and your DNS
provider:

1. Both `seedwelhub.vercel.app` (always present) and the custom domain must
   show **Valid Configuration** with a provisioned certificate. If the
   `vercel.app` URL works but the custom domain fails, the fault is DNS/SSL,
   not the app — compare the two with `node scripts/reliability-check.mjs --url <domain>`.
2. Apex + `www`: pick one canonical host and let the other 308-redirect
   (Vercel default). Ensure `APP_ALLOWED_ORIGINS` lists both if both are kept.
3. Do not touch working DNS records; only add/replace the exact ALIAS/CNAME
   Vercel shows for the domain.
4. `public/.well-known/assetlinks.json` is checked in for `com.seedwelhub.app`;
   it must be reachable at `https://<domain>/.well-known/assetlinks.json`
   (the rewrite excludes paths with files; verify after deploy).

## API reliability rules now enforced in code

- Every handler answers on **every** execution path (`sendJson` or
  `res.end`), including failures — verified by `scripts/verify-vercel.mjs`.
- All outbound HTTP is time-boxed (`AbortSignal.timeout`).
- Notification side effects (email/push) are best-effort: their failure is
  logged server-side and never fails the user-facing action.
- API responses are `private, no-store`; only content-hashed `/assets/*` are
  immutable.

## Graceful degradation matrix (temporary external failures)

| Failure | User impact | Behaviour |
| --- | --- | --- |
| Brevo down/slow | none on screen | Order still places; email marked failed in logs; push still attempts. |
| FCM down/slow | none on screen | In-app notification still written. |
| Firebase Auth slow | login page error toast | `friendlyError` messages; retry possible. |
| Firestore briefly unavailable | data views show ErrorState with retry | `ErrorState` components everywhere; health `?deep=1` turns 503 for monitors. |
| Serverless env missing | checkout uses validated client fallback | `/api/*` answers `501 { configured: false }`; client falls back only for `unconfigured/401/offline`, never for `403/429/409`. |
| New deployment replaces chunks | one reload | ErrorBoundary auto-reloads once, then offers “Reload page”. |

## Recommended external monitoring (zero code)

- UptimeRobot / Better Stack / cron: poll `GET /api/health` every 5 minutes
  from at least two regions (one in Zambia/Southern Africa for the real user
  path) and alert on non-200 or `status != healthy`.
- Weekly: `node scripts/reliability-check.mjs --runs 5 --deep` from CI; keep
  the artifact as the before/after evidence stream.
- Vercel Observability: enable Function duration + error-rate alerts on the
  `api/*` functions.

## Remaining problems (not fixable in this repository)

1. **Seller-pasted external image URLs** (Shopify/Unsplash). Data change
   needed: sellers should re-upload images to the marketplace storage so they
   are served via Cloudinary with the delivery presets. Suggested follow-up: a
   seller-dashboard banner listing listings with non-Cloudinary images.
2. **Dashboard settings** listed above must be confirmed by someone with
   Vercel access (repo cannot read them).
3. **DNS/SSL for the custom domain** must be checked live (see checklist).
4. **Function duration defaults** were left untouched deliberately; if
   Vercel Observability later shows `api/checkout` p95 approaching the
   platform limit on cold starts, set `maxDuration` for that function only,
   with that evidence attached.
5. **Node 24** is pinned; if Vercel ever deprecates the exact minor, builds
   will fail loudly at install — the `engines` field makes this visible in the
   build log rather than at runtime.
