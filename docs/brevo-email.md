# Email verification through Brevo

Seedwel Hub now sends the **email-verification message through Brevo**, while
Firebase Authentication remains the authority for the verification code.

## Why it works this way

Firebase Authentication's built-in verification/password-reset emails are
generated **and delivered by Google**; Auth has no SMTP setting, so it cannot be
pointed at Brevo. To use Brevo you have to own the delivery step:

```
signup / "Resend email"
        │
        ▼
POST /api/send-verification         (api/send-verification.js)
   • proves identity with a Firebase ID token
   • throttles resends (60 s per user)
        │
        ▼
Firebase Admin SDK                  (server/firebaseAdmin.js → verificationService.js)
   • generateEmailVerificationLink()  ← the single-use, expiring code stays Firebase's
        │
        ▼
Brevo transactional API             (server/brevo.js)
   • branded HTML + plain-text message
        │
        ▼
Recipient clicks → Firebase action handler → redeems code →
redirects to /verify-email?…  (VERIFICATION_CONTINUE_URL)
```

If the endpoint is not configured (local dev, a preview without secrets, or a
deployment missing the keys) the client **silently falls back** to Firebase's own
sender, so signup never dead-ends. `POST /api/send-verification` answers
`501 { configured: false }` in that case.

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
| `FIREBASE_PROJECT_ID` / `FIREBASE_CLIENT_EMAIL` / `FIREBASE_PRIVATE_KEY` | yes* | Alternative to the JSON, as separate variables (`\n` escapes are handled). |
| `VERIFICATION_CONTINUE_URL` | no | Where the link lands after Firebase redeems the code. Defaults to `https://seedwelhub.vercel.app/verify-email`. Must be HTTPS. |
| `APP_ALLOWED_ORIGINS` | recommended | Comma-separated origins allowed to call the API (e.g. `https://seedwelhub.vercel.app,https://seedwelhub.com`). `https://localhost` is always allowed for the Android/Capacitor build. |

\* Either form of the Admin credential is fine, but one of them is required.

Optional public override: `VITE_VERIFICATION_API_URL` (only if the API lives on a
different host from the SPA).

## Brevo setup

1. **Authenticate the sending domain.** In Brevo add the domain you will send
   from and publish the DKIM/SPF records it shows you; keep a monitored DMARC
   policy. Verification mail from an unauthenticated domain lands in spam or is
   rejected (`502` from this endpoint).
2. **Create an API key** with transactional-email access only. Paste it into
   `BREVO_API_KEY` — never into `.env.example`, a commit, or a chat message.
3. **Keep the action link intact.** Brevo can rewrite links for click tracking.
   Check the source of a delivered message: if the Firebase action URL is wrapped
   in a Brevo tracking domain, turn off link tracking for transactional mail in
   your Brevo account. A rewritten or prefetched link consumes the single-use
   code and the user is told the link has expired. This endpoint adds no tracking
   pixel and no wrapper of its own.
4. **Watch the free-tier quota** (300 emails/day on the free plan).

## Firebase setup (still required)

1. **Authentication → Settings → Authorized domains** must include the origin of
   `VERIFICATION_CONTINUE_URL` (e.g. `seedwelhub.vercel.app`, your custom domain,
   and the preview/`localhost` hosts you test on). Otherwise Firebase rejects the
   continue URL with `auth/unauthorized-continue-uri`.
2. Enable **Email/Password** sign-in.
3. Keep the Firebase templates configured as well — they are the fallback sender
   and they still send password-reset mail. See `email-branding.md`.

## How to verify it end to end

1. Deploy with the variables set, register a test account.
2. In DevTools → Network, `POST /api/send-verification` should return
   `200 {"sent":true,"via":"brevo"}`.
3. The message arrives from the authenticated domain, the hero logo loads, and
   the button *and* the printed URL both redeem the code exactly once.
4. Clicking the link lands on `/verify-email`, and the page's polling flips to
   "verified".
5. Click the link a second time — it must report expired/already used (that
   proves Firebase, not Brevo, owns the code).

## Endpoint contract

| Status | Body | Meaning |
| --- | --- | --- |
| `200` | `{ sent: true, via: 'brevo' }` | Brevo accepted the message |
| `401` | `{ error: 'unauthenticated' }` | Missing/invalid Firebase ID token |
| `400` | `{ error: 'missing-email' }` | The account has no email |
| `409` | `{ error: 'already-verified' }` | Nothing to send |
| `429` | `{ error: 'rate-limited', retryIn }` | 60 s per-user cooldown, or Brevo throttled us |
| `501` | `{ configured: false }` | Secrets missing — client falls back to Firebase |
| `502` | `{ error: 'delivery-failed' }` | Brevo rejected/unreachable — client falls back to Firebase |
| `500` | `{ error: 'server-error' }` | Unexpected failure |

The response never contains the action link, the recipient address, or any key.
Server logs record only a status/code.

## Known limitations

- The resend throttle is per serverless instance (60 s per user). It stops
  double-clicks and retry loops, not a distributed attack; Firebase's own
  per-address limits still apply.
- Password-reset mail still goes through Firebase's sender. Moving it to Brevo is
  the same pattern (`generatePasswordResetLink` + this endpoint shape) but is not
  implemented here.
- No delivery webhooks/delivery records yet: "sent" means *Brevo accepted* the
  message, not that it was delivered or opened.
- Local `npm run dev` does not serve `/api`; the fallback path is what you get
  there. Use `vercel dev` to exercise the endpoint locally.
