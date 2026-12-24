# Seedwel Hub

**Seedwel Investment Limited** · Buy. Sell. Manage. Grow.

Seedwel Hub is a marketplace and business platform built entirely on **Firebase** for the backend and **Cloudinary** for media. It does **not** use Supabase or any other backend/database service.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | React, React Router, Vite |
| Backend | Firebase (Auth, Cloud Firestore, Cloud Messaging) |
| Security | Firebase Security Rules / server-side authorization |
| Media | Cloudinary (unsigned `seedwel` upload preset, cloud `nqyylkmd`) |

---

## Project Structure

```
src/
├── assets/                     # real logo.png + watermark logo.png (original files)
├── cloudinary/upload.js        # Cloudinary unsigned uploads (no folders)
├── components/                 # reusable UI (cards, states, toasts, etc.)
├── contexts/                   # Auth, Toast, Notification providers
├── firebase/                   # config, auth, firestore, messaging
├── hooks/                      # useAsync, useDocument, usePagination, useDebounce
├── layouts/                    # MainLayout, AuthLayout, Header, Footer
├── pages/                      # every page (marketplace, commerce, comms, admin)
├── routes/                     # (routing is in App.jsx; pages lazy-loaded)
├── services/                   # per-entity Firestore access (single source)
├── utils/                      # formatters, ids, constants, friendly errors
├── App.jsx
├── index.css
└── main.jsx
api/                           # Vercel serverless: social share page + verification email
server/                        # server-only helpers (Firebase Admin, Brevo, templates)
public/
└── firebase-messaging-sw.js    # FCM service worker
firestore.rules                 # Firestore security rules
.env.example                    # documented public env vars
```

---

## Getting Started

### 1. Install

```bash
npm install
```

### 2. Environment

Copy `.env.example` to `.env` and adjust as needed. All values are **public** client
config (safe for the browser). Private keys (FCM VAPID private key, Cloudinary
API secret) must stay server-side and are never committed.

### 3. Run

```bash
npm run dev
```

Open the printed URL. The dev server binds to `0.0.0.0` so it works in preview
environments.

### 4. Build

```bash
npm run build
npm run preview
```

### 5. Verify before shipping

```bash
npm run verify          # full offline suite (docs, routing, commerce, chat…)
npm run predeploy       # verify + production build
```

---

## Deploy

The app is a **Vite SPA** with one serverless share endpoint. Production builds
output to `dist/`.

### Vercel (recommended)

1. Import the GitHub repo in the [Vercel dashboard](https://vercel.com/).
2. Framework preset is auto-detected via `vercel.json` (`vite`, `dist`).
3. Set the public env vars from `.env.example` (or rely on the compiled defaults).
4. Deploy. SPA deep links and `/share/:type/:id` social previews are already
   wired through `vercel.json` rewrites and `api/share.js`.
5. Point your custom domain (e.g. `seedwelhub.com`) at the project.

```bash
npx vercel --prod
```

### Firebase Hosting

```bash
npm run build
npx firebase deploy --only hosting,firestore:rules
```

`firebase.json` serves `dist/`, rewrites every path to `index.html`, and keeps
the FCM service worker uncached. Note: the `/share/:type/:id` Open Graph
handler is a Vercel serverless function — on pure Firebase Hosting, crawlers
fall back to the client-side `ShareLandingPage`.

### Static hosts (Netlify, Cloudflare Pages, GitHub Pages, …)

1. Build command: `npm run build`
2. Publish directory: `dist`
3. SPA fallback is provided by `public/_redirects` (`/* /index.html 200`) and
   `public/404.html` (sessionStorage deep-link bounce for hosts that only
   support a custom 404 page).

### Production checklist

| Item | Status |
| --- | --- |
| `npm run verify` passes | required |
| `npm run build` succeeds | required |
| Firestore rules deployed (`firestore.rules`) | required |
| Firebase Auth: Email/Password enabled | required |
| Brevo verification + password-reset codes (`api/send-verification`, `api/send-reset-code`) | optional — verification has no fallback; reset can use a Firebase link on 501/502 |
| Cloudinary unsigned `seedwel` preset | required |
| FCM web push + public VAPID key | optional (push) |
| Custom domain + HTTPS | recommended |
| `robots.txt` / `sitemap.xml` / PWA `manifest.json` | shipped in `public/` |

---

## Backend Setup (once, in the Firebase console)

1. **Authentication** — enable **Email/Password** sign-in, and add every host that
   serves the app to **Authentication → Settings → Authorized domains**. If login
   reports “Something went wrong. Please try again.”, follow
   [`docs/auth-troubleshooting.md`](docs/auth-troubleshooting.md) — the console now
   logs the exact Firebase code and the setting to fix.
2. **Firestore** — create a database; deploy the rules in `firestore.rules`.
3. **Cloud Messaging** — create a Web Push (FCM) project and set the **public
   VAPID key** in `.env` (`VITE_FIREBASE_VAPID_PUBLIC_KEY`). The private key stays
   in the Firebase console. Deploy `firebase-messaging-sw.js` via `public/`.
4. **Brevo (verification + password-reset codes)** — set `BREVO_API_KEY`,
   `BREVO_SENDER_EMAIL`, a Firebase Admin credential
   (`FIREBASE_SERVICE_ACCOUNT_JSON`, or the split `FIREBASE_*` fields) and
   `APP_ALLOWED_ORIGINS` in the host's encrypted environment, and authenticate
   the sending domain in Brevo. Verification mail then goes out from your own
   domain; verification has no Firebase-link fallback. Password reset tries the
   Brevo code first and can fall back to Firebase's link on `501`/`502`. Full
   walkthrough: [`docs/brevo-email.md`](docs/brevo-email.md).
5. **Cloudinary** — the app uses the existing **unsigned** `seedwel` upload preset
   with cloud `nqyylkmd`. **Cloudinary has no folders** — do not create or require
   any folders. (If the preset is not unsigned, switch it to unsigned in the
   Cloudinary console so client uploads work without an API secret.)

---

## Security Model

- Users map to Firebase Auth UID; the Firestore `users/{uid}` document stores the
  profile and `role`.
- **Default role is `user`.** A normal user can never choose `role: admin` — this
  is enforced by Firestore Security Rules (see `firestore.rules`), never by
  frontend visibility.
- **Making someone an admin:** set `role: 'admin'` on their `users/{uid}`
  document in the Firestore console. `AuthContext` holds a realtime subscription
  to the signed-in user's own document, so the change is detected immediately —
  the Admin tab appears in the header nav (and the profile/dropdown links and
  the `/admin` route guard open up) without logging out and back in. Revoking
  the role works the same way, in reverse.
- Admin operations are gated on both the UI (Admin tab) and the rules
  (`isAdmin()`).
- Private data (orders, payments, conversations, messages, notifications) is only
  readable/writable by the owner, the relevant business/seller, or an admin.
- Quotations, invoices and receipts are world-readable by design: they are shared
  with customers (who may not have accounts) and carry the public verification
  code used by the `/verify/:code` page. Writes stay restricted to the customer,
  the owning business and admins.

---

## Media Uploads

All media (profile photos, logos, cover images, product/service images, post media,
videos, payment proofs, chat images) upload to Cloudinary using the existing
**unsigned** `seedwel` preset. The returned URL is stored in Firestore — media is
**never** stored inside Firestore.

The homepage hero is one full-width banner area built from **five auto-scrolling
professional banners** — Buy, Sell, Services, Connect and Manage &amp; Grow — each
with its own marketplace photograph in `src/assets/banners/`, the official
Seedwel mark (logo + "Buy. Sell. Manage. Grow." lockup) as a separate overlay,
CTAs, and per-banner copy. The carousel auto-plays every few seconds, pauses on
hover/focus, restarts its timer after any manual navigation, and supports
touch/pointer **swipe** plus arrow and dot controls. Dots show the active
banner. Inside the hero, always-visible **feature highlights** (Trusted ·
Connected · Grow · Support), the search bar and the Products / Businesses /
Services **statistics** stay beneath the banners. Those totals come from
Firestore aggregation counts (not the homepage's capped card queries), and a
failed count stays visibly unavailable instead of displaying a misleading
zero. The final homepage call-to-action adapts for guests, buyers, sellers
awaiting verification and verified sellers, so existing customers are never
sent back to Sign Up. Everything is responsive without horizontal overflow;
the categories and featured sections below the hero are untouched.

### Delivery sizing, low-data mode, mobile home & pre-upload compression

- **Cloudinary presets (`src/utils/media.js`):** normal delivery presets are
  `card 400` (~400px), `detail 800` (~800px), `preview 1200` (~1200px) and
  `avatar 200` (~200px) with `f_auto,q_auto`. Non-Cloudinary URLs and already
  transformed `/f_auto` URLs pass through untouched.
- **Low-data mode** (Settings → Privacy toggle, or the browser's Save-Data flag):
  - `cloudinaryUrl` in low-data mode uses `q_auto:low` and caps widths: `card`,
    `detail` and `preview` at **400px** (`w_400`, even for `preview`/`detail`),
    and `avatar` at **≤200px** (default 96px, explicit `width` capped at 200).
  - `cloudinarySrcSet` in low-data mode also shrinks its width list — it never
    emits `w_800` or `w_1200` candidates (`<=400` for card/detail/preview,
    `<=200` for avatars).
  - Explicit choice beats Save-Data: `setLowDataMode(true)` stores `'1'` (always
    on); `setLowDataMode(false)` stores `'0'` (always **off**, even when
    `navigator.connection.saveData` is true); deleting the key follows
    Save-Data again. Toggle changes dispatch `seedwel:lowdatachange` via
    `subscribeLowData` so mounted `Image`s and chat videos update live.
  - `<Image>` defaults to lazy loading (`loading="lazy"`) and `decoding="async"`;
    `priority` is reserved for above-the-fold images (`priority` on product
    detail's main image, lazy `card` thumbnails).
  - `ImageLightbox` serves the stage photo at `preview` preset (`<=400px` in
    low-data) and thumbnails at `width: 120` card transforms.
  - Seller promo banners in `BannerCarousel` (Cloudinary uploads often missing
    `imageSmall`) go through Cloudinary `detail` transforms instead of raw
    originals (local bundled brand slides keep their exact `imageSmall 960w` /
    `image 1600w` srcSet). Seller promo `<img>` cards on HomePage and DealsPage
    use `cloudinaryUrl(..., { preset: 'card' })` + lazy loading.
  - Chat `<video>` bubbles (`ChatVideo`) use `preload={lowData ? 'none' : 'metadata'}`
    so opening a thread in low-data mode never preloads video bytes.
- **Mobile home (≤640px — the exact breakpoint where `src/index.css` hides
  `.hero .banner-carousel`, `.hero__stats` and `.home-secondary-section`):**
  `HomePage` tracks `matchMedia('(max-width: 640px)')` (initialised synchronously
  on the client, default `false` for SSR so server markup is unchanged). On
  mobile viewports it:
  - **Skips** `getActiveBanners(4)` (hero carousel promos) and does not mount
    `BannerCarousel` (so its local hero WebP photos never download on a phone).
  - **Skips** `getLatestServices(8)` (Popular services `.home-secondary-section`).
  - **Skips** `getMarketplaceStats()` (three count aggregations used only by
    `.hero__stats`) and does not mount the CSS-hidden `LogoMarquee` strip.
  - **Still fetches** the visible mobile sections: Best Deals product rail
    (`getLatestProducts(24)` on mobile vs `48` on desktop + shared promotions for
    promo pricing), New Arrivals (`sections.newest` from that same product read)
    and Featured businesses (`getFeaturedBusinesses(6)` via
    `where('isFeatured','==',true)`). It never deletes hero text from SSR.
- **Storefront (`BusinessDetailPage`):** products and services tabs are capped at
  36 items (`getProductsByBusiness(id, 36)` / `getServicesByBusiness(id, 36)`),
  reviews are fetched **only when `tab === 'reviews'`**, and the header stars and
  review count read `business.rating` / `business.reviewCount` (maintained by
  `recomputeAggregates`). Seller Dashboard and PromotionsTab call the same
  service functions without a count and keep their larger default of 150 items.
- **Client-side image compression before upload (`src/cloudinary/upload.js`):**
  `uploadToCloudinary` compresses large raster images when `resourceType ===
  'image'` (both auto-validated and explicit `resourceType: 'image'` uploads):
  `shouldCompressImage` only selects `image/jpeg`, `image/png` and `image/webp`
  files of **≥400 KB** (`MIN_COMPRESS_BYTES`), skipping small images, GIF
  (preserves animation), SVG, HEIC, videos and documents. Compression downscales
  to a maximum long edge of **1600px** (`computeTargetSize`, never upscales) and
  encodes WebP at **quality ~0.78** (`COMPRESS_QUALITY`, JPEG fallback when a
  browser cannot encode WebP), using `createImageBitmap` (or `<img>`) + canvas
  `toBlob`. Any decode/canvas/API failure — or a result larger than the original —
  **silently uploads the original file**. Validation of the original file via
  `validateUploadFile` (10MB image / 80MB video caps and allowed types) still
  runs unchanged before compression for uploads without explicit
  `resourceType`, and **no `folder` field** is ever added to `FormData` (the
  unsigned Cloudinary preset has no folders).
- **`index.html` connection budget:** `<link rel="preconnect">` is limited to
  **two** high-traffic origins only — `https://firestore.googleapis.com` and
  `https://res.cloudinary.com` — while `firebase.googleapis.com`,
  `identitytoolkit.googleapis.com`, `www.gstatic.com` and `api.cloudinary.com`
  use cheap `dns-prefetch` instead of opening five TLS sockets at startup.

### One service worker for push and caching (`public/firebase-messaging-sw.js`)

Only **one** service worker is registered (at `/firebase-messaging-sw.js`, served
`no-store`/`no-cache` via `vercel.json`). It keeps the FCM compat `importScripts`,
`firebase.initializeApp` and `firebase.messaging()` so push delivery is
untouched, and it does NOT register competing `notificationclick`/`push`
listeners. It does not call `showNotification` inside `onBackgroundMessage` for
`notification`-bearing payloads (FCM's compat SDK already displays those once —
doing both caused duplicate notifications); only rare pure `data`-only pushes
get a fallback notification, which embeds `FCM_MSG.fcmOptions.link` so FCM's own
click handler focuses/opens it on our origin. `server/pushService.js` now builds
`webpush.fcmOptions.link` from a sanitised same-origin target (`pushTargetPath` /
`pushTargetLink` honouring `data.url`, `orderId`, conversation/product/business
IDs and type, never external or `/api/` URLs) instead of hard-coding `/messages`
on `seedwelhub.vercel.app` for every push.

The same worker adds conservative runtime caching with named caches
(`seedwel-shell-v2`, `seedwel-static-v2`, `seedwel-media-v2`):
- Precached app shell + network-first navigations with cached `index.html` / `/`
  offline fallback when offline.
- Cache-first (with age budget — **not** background revalidation, which costs
  extra data) for hashed `/assets/*` bundles (120 entries / 30 days) and
  Cloudinary `/image/` deliveries (120 entries / 7 days) — only HTTP 200 `ok`
  responses are cached.
- Only old `seedwel-*` caches are deleted on `activate` (unrelated caches and
  Firebase SDK storage are never deleted).
- Never intercepts or caches: non-`GET` requests, `/api/` endpoints, Firestore,
  Identity Toolkit, FCM, requests with an `Authorization` header, or videos.
  All work lives in the same root-scoped worker as FCM, so it never conflicts
  with push notifications.

---

## Opening titles (the app intro)

The home page opens with a short, cinematic, **skippable** title sequence —
`src/components/AppIntro.jsx` + the `App intro` block in `src/index.css`:

1. **"Seedwel Investment Limited — Presents"** fades in over a deep-navy backdrop
   with slow green/navy auroras and cinematic letterbox bars.
2. The **official Seedwel mark** (`Reallogo-hero.webp`, a 512px transparent
   rendition of `src/assets/Reallogo.png`) slams in with a soft camera flash, a
   light streak, a shock ring, a rotating halo and a short screen shake.
3. The **official SEEDWEL HUB lockup** (`wordmarklogo-dark.webp`, the same
   artwork as `wordmarklogo.png` reversed for dark surfaces — SEEDWEL + tagline
   in light ink, HUB + dashes in brand green) wipes in, a light sheen crosses
   it, and *"A marketplace built for connection and growth."* settles underneath.
4. A thin time-progress bar runs along the bottom, then the whole overlay
   zooms/fades away into the app (~5.2s total, end card readable for ~1.6s).

`INTRO_TIMELINE` in `AppIntro.jsx` is the single source of truth: the same
numbers drive the JS dismissal timers **and** are written onto the overlay as
CSS custom properties (`--intro-slam`, `--intro-wordmark`, …), so the CSS
choreography and the timers can never drift apart. The dismissal timers start
on the first painted frame (`requestAnimationFrame`), which is when the CSS
animations begin, so a slow mount can never cut the sequence short.

**Guards and accessibility**

- **Once per session** (`sessionStorage` key `seedwel:intro-seen`) and only on
  the home route: a shared product / order / message / verification deep link
  opens its destination immediately instead of playing titles first.
- **Reduced motion** (`prefers-reduced-motion: reduce`) is handled in `main.jsx`
  before the overlay mounts — those users go straight to the app, and if the
  preference flips on mid-intro the overlay is dismissed at once.
- **Skippable at any instant**: the Skip button (focused on open), a click/tap
  anywhere, or any key. Tab stays on the dialog's Skip button (focus never
  wanders into the app behind the overlay), and Ctrl/Cmd/Alt shortcuts (reload,
  zoom, history) are not hijacked.
- Wheel/touch scrolling behind the overlay is blocked with listeners rather
  than `overflow: hidden`, so the desktop scrollbar never causes a layout shift
  when the intro leaves.
- If storage is blocked the intro simply plays once in memory — a decorative
  sequence never blocks the app.
- The overlay is a `role="dialog" aria-modal="true"` with an accessible name;
  the lockup image carries the text "Seedwel Hub — Buy. Sell. Manage. Grow."
  as its alt text.

`scripts/verify-intro.mjs` (part of `npm run verify`) locks the timeline
contract, the JS↔CSS token wiring, the brand-asset usage (official mark +
official lockup, no text-only stand-ins), the reduced-motion/session/deep-link
guards, and the responsive rules in place.

---

## Feature Map

- **Auth:** register → verify email → login → profile → logout; password reset.
- **Marketplace:** home, marketplace, products, product detail, services, service
  detail, businesses, business profile, search (loading/empty/error/retry states).
- **Location-aware marketplace:** with the user's consent the marketplace
  detects an approximate location (browser geolocation → keyless reverse
  geocoding) or lets the user pick one manually (country → region/province →
  city/town → nearest area). Products, services, businesses and search results
  are then ranked nearest-first — nearest area → same city → same region →
  same country → other locations — while listings from other locations stay
  visible below a "Other locations" divider. A location bar shows
  "Showing {type} near {place}", category/search filters keep working, and
  precise coordinates are never stored, displayed or exposed (only the coarse
  town/country is kept, in localStorage). Because no coordinates are stored the
  Marketplace's **Distance** filter maps the requested radius onto the coarse
  tiers it *can* honour — "Anywhere (nearest first)", "Nearest area", "Same
  city/town", "Same region", "Same country" — and listings render under
  labelled distance-band headings ("Near you", "Same city/town", …) so buyers
  always see how close a product is, never a fake precise-km figure.
- **Seller (same account, every user):** there is no permanent buyer/seller
  role — any account can buy and can start selling. A clear **Start Selling**
  entry sits in the main menu (Marketplace, Account hub and the buyers'
  Marketplace banner for signed-in users who don't sell yet). Seller setup
  captures and confirms the seller's location (browser detection or manual
  city/area) on the same account — no second account is ever created — then
  unlocks the Seller Dashboard. The Seller Dashboard opens on a new
  **Overview** tab that summarises Sales & earnings (money received from
  receipts, order value, orders in progress, awaiting payment) with quick
  links into every working area; Add/Edit Product now includes a live listing
  preview before publishing, and new products automatically inherit the
  seller's location so nearby buyers find them first.
- **Commerce:** orders, order detail, order tracking, payments, payment detail,
  quotations, invoices, receipts, document QR verification.
- **Communication:** messages, conversations, groups, group chat — powered by a
  fixed-layout messaging workspace (fixed header, scroll-only message list,
  fixed composer) with replies, reactions, stars/pins, edit/delete, forwarding,
  read receipts, typing & presence, voice notes, attachments with preview +
  caption, emoji/stickers, camera, location sharing, in-conversation search,
  media/starred/pinned panels, mute/block/report, and full group admin
  controls (@mentions, member management, announcements, permissions).
  Threads open on the unread divider (messages below stay unread until you
  reach the bottom); reading older messages never yanks you down — a
  "↓ N new messages" pill returns you to the latest.
- **Notifications:** FCM web push + in-app notification center with tabs and an
  unread-count bell in the header. Covers new orders & order updates,
  quotations, invoices, receipts, payments, payment confirmations, payment
  proof submitted/rejected, new reviews (seller activity), **new direct
  messages and replies** (per-conversation mute/block honoured; recipients
  actively reading a thread are not spammed), **group messages** ("New message
  in {group}" / "{name} replied in {group}"), and **account alerts** (e.g. a
  password reset was requested). Every notification opens the exact page it
  refers to (order, payment,
  message thread, group, document…), supports mark-as-read and mark-all-as-read,
  and per-category preferences live in Settings → Notifications. Background
  delivery uses the FCM service worker; actual push dispatch stays server-side
  (FCM Admin/Cloud Function) with tokens stored in `deviceTokens`.
- **Promotions & deals:** sellers schedule discounts from the Seller Dashboard →
  **Promotions** tab (percentage *or* fixed new price, product picker, start/end
  date & time, promotion image, description, enable/disable, live
  Was / Now / Save / % preview). Seedwel Hub starts a promotion at its scheduled
  time, counts it down ("Ends in 2h 35m") and stops it at the end time —
  expired promotions disappear from every shopper-facing surface automatically.
  Sellers can also publish a **promotional banner** that rides the same
  schedule and appears in the homepage hero carousel. The homepage merchandises
  the results as 🔥 Best Deals, ⚡ Flash Deals (ending within 24h),
  🏷️ Discounts from 10% Off, 📢 Seller Promotions, 📍 Deals Near You and
  🆕 New Arrivals, with a full `/deals` catalogue filterable by discount depth.
  See *Promotion integrity* below for how the pricing is protected.
- **Admin:** dashboard, users, businesses, products, orders, payments, reports,
  verification, security.
- **Global:** 404 page + React Error Boundary; every Firebase page has loading /
  empty / error / success / not-found states.

---

## Promotion integrity (promotions are never trusted from the browser)

A promotion decides what a buyer pays, so it is never taken at face value from
the stored document. Three layers cooperate:

1. **`src/utils/promotions.js`** — pure domain logic and the single source of
   truth for promotional pricing. `computePricing()` refuses anything that is
   not a genuine reduction (a "new price" at or above the original, a 0% or
   negative discount, a discount above 90%, a non-numeric price). Money is
   rounded to whole units so `Was − Now === Save` always holds on screen.
2. **`src/services/promotionService.js`** — every read runs each document
   through `resolvePromotion()`, which **recomputes** the price from
   `(originalPrice, type, value)` and **re-checks the schedule against the
   reader's clock**. The stored `status`, `promoPrice` and `savings` fields are
   ignored. A promotion whose document still says `"active"` but whose end time
   has passed resolves to `expired` and vanishes from the UI. `applyPromotion()`
   additionally clamps the "Was" figure to the product's own list price, so a
   seller cannot inflate the original price after the fact to fake a bigger
   saving.
3. **`firestore.rules` → `/promotions`, `/promoBanners`** — the enforcement
   layer. Only the owning seller (verified against the business document via
   `ownsBusiness()`) may write, ownership cannot be transferred by an update,
   and a document is rejected outright unless
   `0 < promoPrice < originalPrice`, `1 ≤ discountPercent ≤ 90`, and both
   `startAt` and `endAt` are present.

`npm run verify` runs `scripts/verify-promotions.mjs`, which locks all of the
above in — including the anti-tamper cases (inflated "Was" price, forged
`status: active`, tampered `promoPrice`) and every schedule transition.

---

## Email deliverability and Seedwel Hub branding

See [docs/email-branding.md](docs/email-branding.md) for the exact Firebase Auth email scope, Seedwel Hub brand tokens, production template checklist, and event coverage boundary.

The verification screen now tells people to check **Inbox** *and*
**Spam/Junk**, and offers concrete "can't find it?" guidance. **This is a
mitigation, not the fix.** Firebase Authentication's default sender
(`noreply@<project>.firebaseapp.com`) is a shared domain that you do not control
and cannot authenticate, which is why Gmail and Outlook are quick to filter it.

To actually fix deliverability, move to a custom authenticated sending domain:

1. **Use your own domain** for sending (e.g. `no-reply@seedwelhub.com`) — a real,
   professional sender address, not a shared Firebase subdomain.
2. **SPF** — publish a TXT record authorising your sending service's servers.
3. **DKIM** — publish the provider's public key and enable signing so each
   message is cryptographically verifiable.
4. **DMARC** — publish a policy (start at `p=none` with `rua=` reporting, then
   tighten to `quarantine`/`reject` once SPF+DKIM pass consistently).
5. **Configure the sender in Firebase:** Authentication → Templates →
   customise the sender name/address and the reply-to, and (for full control of
   the template and headers) point the action URL at your own domain.
6. **Keep the template clean:** a clear subject, real text, few links, no
   all-caps or spam-trigger phrasing, and a plain-text alternative.
7. **Rate-limit resends** so a user cannot trigger a burst of identical
   verification emails — bursts hurt domain reputation.
8. **Test before trusting it:** send to Gmail, Outlook, Yahoo and a corporate
   mailbox, and check the results with a seed-test tool (mail-tester or similar)
   to confirm SPF/DKIM/DMARC all pass.

For full control, send verification mail through a dedicated provider
(SendGrid, Mailgun, Postmark, SES) from a Cloud Function using
`generateEmailVerificationLink()` from the Firebase Admin SDK, rather than
Firebase's built-in sender.

---

## Composite Firestore Indexes — not required

Firestore only serves a `where` filter combined with an `orderBy` on a different
field if a matching **composite index** exists for that collection/field pair.
Missing indexes used to break the seller dashboard, groups, notifications and
most list screens with a `failed-precondition` ("The query requires an index")
error. On metered mobile data, downloading whole collections and sorting on a
phone also burned mobile bundles and made list screens slow.

The app now avoids both problems — **bounded AND index-free** — via pure
`src/utils/queryPlan.js` and the shared helpers in `src/services/_base.js`
(`queryOnce`, `listAll`, `subscribe`):

- **Unfiltered queries** (`constraints.length === 0`) MAY use single-field
  `orderBy` + server `limit` — Firestore creates single-field indexes
  automatically. Callers that omit `limit` still get a bounded default limit
  (200, max 500), never an unbounded full-collection download.
- **Filtered queries** (`where` equality, `array-contains` or single-field range
  filters) NEVER send an extra-field server `orderBy`. When a sort or `limit` is
  requested they run with `where` + a bounded **server `limit` window**
  (`Math.min(300, Math.max(100, limit * 3))`, or ~200 when no `limit` was given),
  then sort locally with `timestampMillis` and slice to `options.limit`. Plain
  filtered reads with no sort (and `limit: 1` existence checks) send `limit`
  directly on the server.
- **Bounded-window approximation caveat (important to understand):** when a
  filtered query carries only `where` constraints and no server `orderBy`,
  Firestore returns matching documents in its default (document-ID) order —
  except single-field inequality filters (e.g. `endAt > now`), where Firestore
  applies implicit order on the inequality field. Because we sort and slice
  locally inside that bounded window, a filtered, locally sorted list is a
  **bounded-window approximation** of the global newest/top N: if a filter
  matches far more documents than the window size (e.g. 5,000 products in one
  category and a 200-doc window), items outside the fetched window are not seen
  by that read, so it is not guaranteed to be the global latest N. Unfiltered
  lists (`orderBy('createdAt')` + `limit` on the server), featured items queried
  with `where('isFeatured', '==', true)`, active promotions queried with
  `where('endAt', '>', now)` and windowed search (which walks `createdAt` windows
  via single-field index) are unaffected.
- **Pagination (`src/services/_pagination.js` `pageQuery`):** unfiltered
  `marketplaceProducts` uses real key-set (`startAfter`) pagination with server
  `limit(pageSize)` on the automatic single-field `createdAt` index (~12 docs
  read per page). Category/business filtered `marketplaceProducts` reads a
  bounded ~120-doc window once, caches it in memory briefly (~15s) and pages over
  that window by numeric offset returning `{ docs, nextCursor, done }` — "Load
  more" pages through an already-downloaded bounded window instead of re-fetching
  a whole category.
- **Windowed search (`src/services/_windowedSearch.js`, lazy-loaded on demand):**
  `searchProductsPage` / `searchServicesPage` / `searchBusinessesPage` walk
  single-field `createdAt` windows (no `where` on the server → no composite
  index), apply the search term **and** `category` filter inside `matches`
  **before** slicing `pageSize`, respect a scan budget (≤300 docs by default per
  call) and cursor-paginate (`nextCursor`/`done`). Raw fetched windows (independent
  of the search word) are kept in memory for ~20s so typing another letter or
  switching category reuses windows already downloaded. Search helpers skip
  eagerly bundling their walker into initial JS (`import('./_windowedSearch')`).
- **Uncapped exceptions — only true aggregates/counts:** exact totals use
  `countDocuments` (`getCountFromServer` aggregation, NEVER given a `limit`) and
  `reviewService.recomputeAggregates` uses explicit `{ unbounded: true }` on
  `queryOnce` (still NO server `orderBy`) so `rating`/`reviewCount` averages are
  computed over **all** of an item's reviews, not a default window.

### In-flight deduplication and opt-in TTL read cache (`src/utils/queryCache.js`)

- **Pure in-memory only:** `queryCache` is a short-lived `Map` in JS memory. It
  never writes query results to `localStorage` or IndexedDB.
- **In-flight dedupe on every read-once (`queryOnce`, `getById`, `listAll`):**
  concurrent identical reads share ONE promise, and the in-flight map is cleared
  as soon as that promise settles — it is **not** a lasting cache.
- **TTL caching is opt-in only (`cache: true` + `ttl`/`cacheKey`, not default):**
  enabled only on public home rails and public stats — latest products/services,
  featured products, category rails, featured businesses (`isFeatured == true`),
  categories, active banner pool and `getMarketplaceStats` — so repeat visits
  don't re-download identical rails. `options.force === true` (or `refresh`)
  bypasses it.
- **Failures are never cached** (a rejected request is removed from the cache
  immediately so retry always hits the network), and local writes via
  `createDoc`/`saveDoc`/`patchDoc`/`removeDoc` invalidate that collection's cached
  entries (plus marketplace stats for product/business/service writes).

No console index setup is needed — deploy and everything works.
`npm run verify` includes `scripts/verify-lowdata.mjs` covering all of these rules.

---

## Notes

- The build splits Firebase and React into separate chunks; jsPDF is only
  downloaded the first time a user generates a PDF.
- Collections are created only as required by implemented features.
- No Supabase, no second database, no Cloudinary folders.
- PWA install metadata lives in `public/manifest.json`. Push delivery AND
  bounded shell/static/image caching share the single
  `public/firebase-messaging-sw.js` (no competing second SW is registered).
  `npm run verify` runs `scripts/verify-lowdata.mjs` (FLOW_SUITES) alongside all
  the earlier suites.
- Security headers (nosniff, Referrer-Policy, frame denial, HSTS, Permissions-Policy)
  are set in `vercel.json` and mirrored in `firebase.json` for Hosting.

---

## Android (Capacitor)

The repository now includes the Capacitor Android project and native lifecycle
support. The Android display name is `SeedwelHub`, the application ID is
`com.seedhub.app`, and Capacitor loads `https://seedwelhub.vercel.app`. The ID
change was explicitly authorized as a new app identity because
`com.seedwelhub.marketplace` was published; it is not an in-place update for
existing installs. The native wrapper uses the same Firebase/Firestore and
Cloudinary-backed application rather than a separate demo app.

```bash
npm ci
npm run verify
npm run android:sync
# Requires Java 17 and an installed Android SDK:
npm run android:debug
npm run android:release
```

Codemagic runs the production build, verification suite, Capacitor sync, and
release APK/AAB Gradle tasks from `codemagic.yaml`. Secure signing variables and
native setup notes are in [`docs/android-release.md`](docs/android-release.md).
A release build is unsigned until the production signing key is added through
encrypted Codemagic environment variables. Native Android push notifications
also require the matching Firebase Android app configuration and are not claimed
as active until provisioned and tested.

The shared design tokens and responsive component conventions are documented in
[`docs/design-system.md`](docs/design-system.md).
