# Marketplace upgrade stages

## Branding decision

The owner confirmed **Seedwel Hub remains the website and email product brand**. The Android wrapper uses the display name `SeedwelHub` and application ID `com.seedhub.app`, explicitly authorized as a new app identity because `com.seedwelhub.marketplace` was published. Do not reuse the legacy ID for this new app or treat it as an in-place update to existing installs.

## Repository audit (18 December 2026)

- The application is a React/Vite client using Firebase Auth and Firestore, with Capacitor for Android. The only repository API endpoint found is the server-rendered share page; there is no authenticated application backend or Firebase Admin/Cloud Functions setup.
- The only implemented outgoing emails are Firebase Authentication verification and password reset. Marketplace events currently use in-app notifications. No Brevo SDK, API integration, webhook, template service, or Brevo configuration key is present in repository environment examples. Deployment provider secrets cannot be inspected from this checkout.
- Checkout places separate orders for each seller/currency group. Existing seller payment instructions and methods are seller-managed, and one product/service checkout form still uses a static method list.
- Quotations, invoices, payment proofs, receipt records, PDF rendering, seller order tools, and support/dispute flows already exist. They should be incrementally improved rather than replaced.
- `codemagic.yaml` runs verification, web build, Capacitor sync, and Android APK/AAB release tasks. This change has not run Codemagic or a native device test; signing and Firebase Android messaging still need external setup as described in `android-release.md`.

## Stage 1 — manual payment review hardening (implemented in source)

- Seller order tables no longer expose a direct payment-status selector; sellers review proof submissions instead.
- The admin Payments page now reviews submitted/under-review proof records and does not confirm arbitrary pending ledger entries without proof.
- Buyer order updates are restricted to linking a submitted proof and setting the order to `Payment Submitted`/`pending`.
- Seller/admin order payment-status updates require a matching latest proof in the corresponding reviewed state. Proof review updates are constrained to a bounded status decision and reviewer metadata.
- Proof confirmation/rejection updates the proof, its ledger row, and (for non-invoice orders) order payment fields in one Firestore batch. Receipt generation follows successful confirmation. Invoice installment proofs do not mark the parent order paid until the invoice is settled.
- The repository's verification suite checks the service flows and has static assertions for the new rule guards. A Firestore Emulator deployment/test was not available in this stage; deploy and validate the rules in a staging Firebase project before production.

## Remaining stages / external prerequisites

1. **Brevo transactional email:** provision an authenticated server-side runtime and Firebase Admin verification, add the Brevo key only to its encrypted server secret store, then implement templates, event delivery, retries/deduplication, webhook verification, and delivery records. Do not send transactional mail from Vite or mark an event delivered before provider acceptance. Keep the brand Seedwel Hub.
2. **Admin payment configuration:** design a separate platform-managed settings collection and admin UI, carefully separating public checkout labels from private account instructions. Deploy authorization rules and validate role/access behavior before migrating any existing seller settings. Preserve old methods/history.
3. **Checkout/order polish:** review the static `CheckoutForm` methods, status transitions, price/stock/order creation boundaries, partial invoice payments, receipts, and buyer/seller histories. Add only tested compatible schema fields; no reset or destructive migration.
4. **Marketplace and seller quality:** continue focused audits for moderation, trust, search/discovery, storefront/business profiles, inventory, fulfillment, quotations, and support; document what is already working and what requires external integrations.
5. **Release validation:** test website behavior against staging Firebase rules, run Capacitor sync and Android build, then use Codemagic/device tests only with configured signing and platform credentials. No build/device success should be inferred from web verification.

No production records were read, migrated, reset, or deleted for this stage.
