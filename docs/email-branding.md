# Seedwel Hub account email setup

## What the application sends today

For account email, `POST /api/send-verification` (`api/send-verification.js`) and
`POST /api/send-reset-code` (`api/send-reset-code.js`) deliver six-digit
**email-verification** and **password-reset** codes through **Brevo** (see
`docs/brevo-email.md`). Firebase Authentication remains the account authority;
the server stores only hashed codes and applies verified resets through the
Admin SDK. Orders, quotations, payment confirmation, product updates and
administrative activity use in-app notifications only.

`src/firebase/auth.js` is the shared account-email entry point. Verification has
**no Firebase-link fallback**: a missing Brevo configuration is reported on the
verification screen. The forgot-password screen tries the Brevo code first and
falls back to Firebase's own reset-link sender only for `501`/`502` responses.
The Settings → password reset action uses that Firebase link flow directly. For
those link flows, the action code remains provider-generated, single-use and
expiry-checked, with a fixed same-site continuation URL. Registration reports a
verification-send failure separately from the already-successful account creation
and offers a retry on the verification screen.

For Firebase link emails, the Firebase Console owns delivery, sender, subject,
and message template. Brevo templates live in `server/`; neither path exposes
email credentials to the browser, and this repository has no production
Firebase Console or provider credentials.

## Brand specification for Firebase Authentication templates

Configure these in **Firebase Console → Authentication → Templates**:

- Product/sender display name: **Seedwel Hub** (never “SIDUA”).
- Sender address and reply-to: use an address on the verified Seedwel Hub sending domain, once that mailbox/provider has been provisioned. Do not invent an address.
- Logo asset: `https://seedwelhub.vercel.app/Reallogo.png` (use the canonical HTTPS host and ensure the image is publicly reachable by email clients).
- Brand colors: Seedwel green `#22a53d` / dark green `#178a30`; deep navy `#101f36`; light background `#f6f8fb`.
- Email-safe typography: Arial, Helvetica, sans-serif. Use a centered, single-column layout, generous spacing, high-contrast text, and a solid-color action button. Avoid relying on external stylesheets, JavaScript, background images, or web fonts.
- Footer: “Seedwel Hub · Buy. Sell. Manage. Grow.” and a link to `https://seedwelhub.vercel.app`. Add a support email only after the owner supplies and verifies the real support mailbox.

Use concise subjects such as **Your SeedwelHub Verification Code** (email verification — delivered by Brevo as a six-digit code, never a link) and **Reset your Seedwel Hub password** (Brevo code by default, or a Firebase action link for the fallback/Settings flow). Explain why the user received the message, what action is needed, and how to request another code or link. For Firebase password-reset links, keep Firebase's generated action link placeholder intact; never substitute a static link, put action codes in analytics, or include passwords, OTPs, bank details, or other secrets in email copy (the one-time codes are the deliberate exception — they are single-use, short-lived, and hashed at rest). Keep the provider's plain-text alternative enabled.

Firebase's built-in sender can apply the sender name and message copy but does not provide a general-purpose server-side transactional-email engine. For fully custom responsive HTML templates, custom delivery events, or additional transactional mail, provision a trusted server-side provider and authenticated sending domain first; send only from a trusted backend (verification and primary password-reset codes go out this way — see `brevo-email.md`), use Firebase's password-reset action-link flow for Settings and the delivery fallback, and do not add provider credentials to Vite/client environment variables.

## Required production configuration and checks

1. Confirm the production Vercel origin is deployed over HTTPS, the logo is publicly available at the URL above, and the actual support/reply-to mailbox is provisioned.
2. Add each production/staging web origin that should receive an action-link continuation to Firebase Authentication's **Authorized domains**. The existing project uses Firebase Auth domain `phiko-trading.firebaseapp.com`; confirm the production domain is associated with that same Firebase project.
3. Configure the Firebase password-reset template, sender display name, and reply-to for the Settings action and delivery fallback (verification and primary password-reset codes are sent by Brevo — see `brevo-email.md`). Preserve the provider-issued one-time action link.
4. If sending from a custom domain, publish the selected provider's SPF and DKIM records and a monitored DMARC policy before changing the sender address. DNS/provider configuration is external to this repository.
5. Send controlled test messages to Gmail, Outlook, and a mobile mail client. Verify sender/reply-to branding, plain-text fallback, logo loading, action-code expiry/one-time use, correct return pages, and delivery failure/retry behavior. No real recipient mail was sent as part of repository verification.

## Event coverage boundary

Do not describe in-app notifications as email delivery. New quotation, order, payment, business-verification, security, and administrator emails should be added only alongside a trusted backend event trigger, a configured provider, retry/idempotency handling, and tests proving that payment emails are emitted only after the existing verified-payment transition.
