# Seedwel Hub account email setup

## What the application sends today

The repository contains exactly one server-side mail path: `POST /api/send-verification`
(`api/send-verification.js`) delivers the **email-verification** message through
**Brevo** (see `docs/brevo-email.md`). The Firebase Admin SDK generates the action
link, so Firebase still owns the single-use, expiry-checked code. There is no SMTP
client, no other transactional email, and no OTP flow: orders, quotations, payment
confirmation, product updates and administrative activity use in-app
notifications only.

`src/firebase/auth.js` is the shared account-email entry point. Verification mail
is attempted through the Brevo endpoint first and **falls back automatically** to
Firebase's own sender when the server secret is not configured (local dev,
previews, or a deployment without the keys), so signup never dead-ends. Password
reset is still sent by Firebase, and both actions carry a fixed, same-site
continuation URL so web and Capacitor clients land on the branded screens. The
Firebase action code remains provider-generated, single-use and expiry-checked.
Registration reports a verification-send failure separately from the
already-successful account creation and offers a retry on the verification screen.

The Firebase Console owns the actual delivery, sender, subject, and message template. Those project settings cannot be safely changed from this browser-only repository; no email credentials or production Firebase Console access are present here.

## Brand specification for Firebase Authentication templates

Configure these in **Firebase Console → Authentication → Templates**:

- Product/sender display name: **Seedwel Hub** (never “SIDUA”).
- Sender address and reply-to: use an address on the verified Seedwel Hub sending domain, once that mailbox/provider has been provisioned. Do not invent an address.
- Logo asset: `https://seedwelhub.vercel.app/Reallogo.png` (use the canonical HTTPS host and ensure the image is publicly reachable by email clients).
- Brand colors: Seedwel green `#22a53d` / dark green `#178a30`; deep navy `#101f36`; light background `#f6f8fb`.
- Email-safe typography: Arial, Helvetica, sans-serif. Use a centered, single-column layout, generous spacing, high-contrast text, and a solid-color action button. Avoid relying on external stylesheets, JavaScript, background images, or web fonts.
- Footer: “Seedwel Hub · Buy. Sell. Manage. Grow.” and a link to `https://seedwelhub.vercel.app`. Add a support email only after the owner supplies and verifies the real support mailbox.

Use concise subjects such as **Your SeedwelHub Verification Code** (email verification — delivered by Brevo as a six-digit code, never a link) and **Reset your Seedwel Hub password** (password reset — Firebase action link). Explain why the user received the message, what action is needed, and how to request another code or link. For password reset, keep Firebase's generated action link placeholder intact; never substitute a static link, put action codes in analytics, or include passwords, OTPs, bank details, or other secrets in email copy (the verification code itself is the one deliberate exception — it is single-use, short-lived, and hashed at rest). Keep the provider's plain-text alternative enabled.

Firebase's built-in sender can apply the sender name and message copy but does not provide a general-purpose server-side transactional-email engine. For fully custom responsive HTML templates, custom delivery events, or additional transactional mail, provision a trusted server-side provider and authenticated sending domain first; send only from a trusted backend (email verification now goes out this way as server-generated one-time codes — see `brevo-email.md`), use Firebase Admin-generated action links for flows that still need them (password reset), and do not add provider credentials to Vite/client environment variables.

## Required production configuration and checks

1. Confirm the production Vercel origin is deployed over HTTPS, the logo is publicly available at the URL above, and the actual support/reply-to mailbox is provisioned.
2. Add each production/staging web origin that should receive an action-link continuation to Firebase Authentication's **Authorized domains**. The existing project uses Firebase Auth domain `phiko-trading.firebaseapp.com`; confirm the production domain is associated with that same Firebase project.
3. Configure the Firebase password-reset template, sender display name, and reply-to (verification mail is sent by Brevo as a six-digit code — see `brevo-email.md`). Preserve the provider-issued one-time action link for password reset.
4. If sending from a custom domain, publish the selected provider's SPF and DKIM records and a monitored DMARC policy before changing the sender address. DNS/provider configuration is external to this repository.
5. Send controlled test messages to Gmail, Outlook, and a mobile mail client. Verify sender/reply-to branding, plain-text fallback, logo loading, action-code expiry/one-time use, correct return pages, and delivery failure/retry behavior. No real recipient mail was sent as part of repository verification.

## Event coverage boundary

Do not describe in-app notifications as email delivery. New quotation, order, payment, business-verification, security, and administrator emails should be added only alongside a trusted backend event trigger, a configured provider, retry/idempotency handling, and tests proving that payment emails are emitted only after the existing verified-payment transition.
