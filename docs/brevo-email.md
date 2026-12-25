# Email verification through Brevo (six-digit OTP codes)

Seedwel Hub sends **email verification as a six-digit code delivered by Brevo**.
Firebase Authentication remains the authority for accounts and for the
`emailVerified` flag; Firebase action links are deliberately **not** part of
this workflow.

## Why it works this way

Firebase Authentication's built-in verification emails are generated **and
delivered by Google**; Auth has no SMTP setting, so it cannot be pointed at
Brevo. To use Brevo you have to own the code end to end — so instead of an
action link, the server now issues its own one-time code:

```
registration / "Resend Code"
        │
        ▼
POST /api/send-verification              (api/send-verification.js)
   • proves identity with a Firebase ID token
   • issues a crypto-random 6-digit code (server/otpService.js)
   • stores ONLY a salted HMAC-SHA256 hash in Firestore (`emailOtps`)
   • enforces: 10-min expiry · 5 attempts · 60-s resend cooldown ·
     5 codes / 15 min per account · per-IP throttle · old codes invalidated
        │
        ▼
Brevo transactional API                  (server/brevo.js)
   • branded HTML + plain-text message with the code prominent
        │
        ▼
User types the code into /verify-email
        │
        ▼
POST /api/verify-code                    (api/verify-code.js)
   • atomic validate-and-consume (one transaction; single-use)
   • flips emailVerified on the Firebase Auth record via the Admin SDK
   • mirrors the flag onto the users/{uid} profile document
```

The plaintext code exists only in the send pipeline (memory → email body). It
is never stored, never logged, and never returned to any client. If the
endpoint is not configured (local dev, a preview without secrets) both
endpoints answer `501 { configured: false }`; the client shows a clear
"verification is not configured" message — there is **no Firebase-link
fallback** for verification.

## What you must set in the deployment

Set these in **Vercel → Project → Settings → Environment Variables** (or any
encrypted secret store). They are read only by `/api/*`; they are **not**
`VITE_*` and must never appear in `src/`.

| Variable | Required | Purpose |
| --- | --- | --- |
| `BREVO_API_KEY` | yes | Brevo → *SMTP & API → API keys*. Give it transactional-email access only. |
| `BREVO_SENDER_EMAIL` | yes | Address on a **domain authenticated in Brevo** (see below). |
| `BREVO_SENDER_NAME` | no | Defaults to `Seedwel Hub`. |
| `BREVO_REPLY_TO` | no | Real mailbox if you want replies (e.g. support@…). |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | yes* | The service-account JSON on one line. |
| `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY` | yes* | Alternative to the JSON, as separate variables (`\\n` escapes are handled). |
| `EMAIL_OTP_SECRET` | no | Explicit HMAC secret for hashing codes. If unset, a stable secret is derived from the server credentials above. Rotating it invalidates outstanding codes. |
| `APP_ALLOWED_ORIGINS` | recommended | Comma-separated origins allowed to call the API (e.g. `https://seedwelhub.vercel.app,https://seedwelhub.com`). `https://localhost` is always allowed for the Android/Capacitor build. |

\* Either form of the Admin credential is fine, but one of them is required
(both to send and to flip `emailVerified`).

Optional public override: `VITE_VERIFICATION_API_URL` (only if the send API
lives on a different host from the SPA).

`VERIFICATION_CONTINUE_URL` is no longer used by verification. Password reset
uses the Brevo code flow by default; if that endpoint returns `501` or `502`,
the client can fall back to Firebase's own reset-link sender and settings.
Verification never uses that fallback.

## Brevo setup

1. **Authenticate the sending domain.** In Brevo add the domain you will send
   from and publish the DKIM/SPF records it shows you; keep a monitored DMARC
   policy. Verification mail from an unauthenticated domain lands in spam or is
   rejected (`502` from the send endpoint).
2. **Create an API key** with transactional-email access only. Paste it into
   `BREVO_API_KEY` — never into `.env.example`, a commit, or a chat message.
3. **Link tracking is harmless here but keep it off for transactional mail.**
   The code is typed, not clicked; the mail contains no action link at all (the
   only links are the public site and a support mailto).
4. **Watch the free-tier quota** (300 emails/day on the free plan).

## Firebase setup (still required)

1. Enable **Email/Password** sign-in.
2. Keep the Firebase templates configured for the password-reset link fallback
   and the Settings → password reset action. The primary forgot-password flow
   uses Brevo codes. See `email-branding.md`.
3. The verification flip uses the **Admin SDK** (`updateUser(uid, {
   emailVerified: true })`), so the service-account credential above must have
   Firebase Authentication edit rights (the default `firebase-admin` role does).

## Password-reset delivery

`POST /api/send-reset-code` issues and delivers the six-digit reset code through
Brevo. The client falls back to Firebase's password-reset link only when that
endpoint returns `501` (not configured) or `502` (delivery failed). It does not
fall back for `429`, network failures, or other responses, avoiding duplicate
emails. The fallback screen explicitly says a link was sent; it never asks the
user for a code that was not issued. The Settings password-reset action continues
to use Firebase's link flow directly.

## How to verify it end to end

1. Deploy with the variables set, register a test account. The verification
   screen appears only **after** the registration form is submitted and the
   account exists.
2. In DevTools → Network, `POST /api/send-verification` returns
   `200 {"sent":true,"via":"brevo","maskedEmail":"c•••••@…","expiresInSeconds":600,"cooldownSeconds":60}`.
3. The message arrives from the authenticated domain with subject
   **Your SeedwelHub Verification Code**, the code prominent, expiry + security
   notice + support contact, and **no Firebase link** anywhere.
4. Entering the correct code calls `POST /api/verify-code` → `200
   {"ok":true,"emailVerified":true}`; the app reloads the user and the Firebase
   console shows the account as verified.
5. Re-submitting the same code reports it is no longer valid (single use);
   wrong codes count attempts (5 max); "Resend Code" mints a new code and the
   old one stops working.

## Endpoint contracts

### `POST /api/send-verification` (issue + send a code)

| Status | Body | Meaning |
| --- | --- | --- |
| `200` | `{ sent: true, via: 'brevo', maskedEmail, expiresInSeconds, cooldownSeconds }` | Brevo accepted the message |
| `401` | `{ error: 'unauthenticated' }` | Missing/invalid Firebase ID token |
| `400` | `{ error: 'missing-email' }` | The account has no email |
| `409` | `{ error: 'already-verified' }` | Nothing to send |
| `429` | `{ error: 'cooldown' \| 'rate-limited', retryIn }` | 60 s resend cooldown, 5/15 min per account, per-IP throttle, or Brevo throttled us |
| `501` | `{ configured: false }` | Secrets missing |
| `502` | `{ error: 'delivery-failed' }` | Brevo rejected/unreachable |
| `500` | `{ error: 'server-error' }` | Unexpected failure |

### `POST /api/verify-code` `{ code }` (validate + mark verified)

| Status | Body | Meaning |
| --- | --- | --- |
| `200` | `{ ok: true, emailVerified: true }` | Firebase Auth record flipped |
| `401` | `{ error: 'unauthenticated' }` | Missing/invalid Firebase ID token |
| `409` | `{ error: 'already-verified' }` | Idempotent success for duplicate submits |
| `400` | `{ error: 'invalid-code-format' \| 'invalid-code' \| 'no-active-code' \| 'code-expired', attemptsLeft? }` | Bad submission |
| `429` | `{ error: 'too-many-attempts' }` | 5 wrong attempts — request a new code |
| `501` | `{ configured: false }` | Secrets missing |
| `500` | `{ error: 'verification-not-completed' \| 'server-error' }` | Rare failure after consumption — resend a code |

Neither response ever contains the code, the full recipient address, or any
key. Server logs record only a status/code.

## Known limitations

- No delivery webhooks/delivery records yet: "sent" means *Brevo accepted* the
  message, not that it was delivered or opened.
- Password-reset codes use Brevo first; Firebase links are used only by the
  `501`/`502` client fallback and the Settings reset action.
- The per-IP throttle is per serverless instance; the durable limits (cooldown,
  5/15 min) are enforced per account in Firestore.
- Local `npm run dev` does not serve `/api`; use `vercel dev` to exercise the
  endpoints locally (the screen will report that verification is not
  configured otherwise).

## Test coverage

`npm run verify` runs `scripts/verify-otp.mjs` (generation, hashing, expiry,
cooldown, rate limits, single-use + concurrency, account flip, template
content, no-link guarantees, handler/screen/rules wiring),
`scripts/verify-reset-password.mjs` (reset template, fallback policy, client and
server wiring), and the OTP sections of `scripts/verify-brevo.mjs`.
