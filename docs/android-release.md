# Android builds and release signing

The Android project is Capacitor-managed. The new app identity is **SeedwelHub**
with application ID `com.seedhub.app`; Capacitor loads the production website at
`https://seedwelhub.vercel.app`. Keep native source in `android/` and generated
web output in `dist/` (ignored by Git).

`com.seedwelhub.marketplace` was published on Google Play. The owner explicitly
authorized `com.seedhub.app` as a separate app identity, so this is not an
in-place update for installs of the legacy package. The website and email brand
remains “Seedwel Hub”; only the Android display name uses `SeedwelHub`.

## Local workflow

```sh
npm ci
npm run verify
npm run android:sync
# With Java 17 and Android SDK installed:
npm run android:debug
npm run android:release
```

`android:release` produces
`android/app/build/outputs/apk/release/app-release.apk` and
`android/app/build/outputs/bundle/release/app-release.aab`. Local release outputs
are unsigned unless all four release signing environment variables are present.
The final APK and AAB must be inspected and tested before distribution.

### Validation status (18 December 2026)

- `npm run verify` passed, including the Android identity, permission, signing,
  and deep-link regression checks.
- `npm run android:sync` and the production Vite build passed.
- `npm run android:release` could not complete in this sandbox: the Gradle
  wrapper could not download `gradle-8.11.1-all.zip` because
  `services.gradle.org` is unreachable. No APK/AAB was produced or device-tested
  here; rerun the release command in a Java 17/Android SDK environment with the
  required network access.

## Codemagic

`codemagic.yaml` builds and verifies the web app, syncs Capacitor, then runs
`assembleRelease bundleRelease`. Its `APP_ID` is `com.seedhub.app`, and it
publishes APK and AAB artifacts. The workflow intentionally does not pin an
`instance_type`; Codemagic selects its default machine. If that machine is
unavailable, the account owner must enable a compatible machine/billing tier.
An unsigned release is suitable for CI/build validation only, not Google Play
distribution.

For signed releases, store these values in Codemagic's encrypted environment
variables (never in Git):

- `ANDROID_KEYSTORE_BASE64`: base64-encoded upload keystore.
- `CM_KEYSTORE_PASSWORD`
- `CM_KEY_ALIAS`
- `CM_KEY_PASSWORD`

The workflow decodes the keystore into the temporary build directory with
restrictive file permissions. Gradle validates that signing is either fully
configured or not configured at all. The keystore is not bundled as an artifact.
These signing mechanisms are unchanged by the application ID migration.

## Integration audit

- **Firebase/backend:** the existing public web configuration and Firebase
  project `phiko-trading` are unchanged. Firestore, Cloudinary, and the existing
  email/password authentication flows continue to use that backend. Add
  `https://seedwelhub.vercel.app` to Firebase Authentication's authorized domains
  if it is not already present; do not replace the Firebase `authDomain` with the
  website domain.
- **Google Sign-In:** this checkout implements email/password authentication but
  has no Google Sign-In provider, OAuth client, or native Google auth plugin.
  Enabling it requires Google/Firebase Console credentials and a tested
  integration; no credentials have been invented here.
- **Push notifications:** the existing web FCM service worker and public VAPID
  key are preserved. Native Android push is not currently provisioned: there is
  no `google-services.json` or native Capacitor push plugin in this checkout.
  Register the Android app as `com.seedhub.app` in Firebase, supply the matching
  ignored `android/app/google-services.json`, and configure/test native messaging
  before claiming push support. `POST_NOTIFICATIONS` is declared for Android 13+;
  runtime permission and device delivery still require testing.
- **Deep links:** the existing `seedwelhub://` scheme is preserved and
  `seedhub://` is accepted as an alias. HTTPS intent filters cover
  `seedwelhub.vercel.app` and the legacy `seedwelhub.com` host. The supplied
  association is checked in at `public/.well-known/assetlinks.json` for
  `com.seedwelhub.app` with the JSON-provided SHA-256 fingerprint. This package
  differs from the configured application ID `com.seedhub.app`; it does not
  verify links for that app until an authorized matching target is added or the
  app ID is aligned. Deploy the file to `/.well-known/assetlinks.json` and test
  both custom and HTTPS links. Custom links still work independently of app-link
  verification.
- **Permissions:** Internet, network state, camera, microphone, coarse/fine
  location, and notification permissions are declared. Camera, microphone, and
  location runtime flows need physical-device testing; manifest declarations do
  not grant runtime permission.
- **Package-dependent files:** the native activity, Android tests, Gradle
  namespace/application ID, resource package name, FileProvider authority, and
  Codemagic `APP_ID` use `com.seedhub.app`. The FileProvider authority remains
  derived from `${applicationId}` rather than hard-coded.

## External setup required before distribution

1. Add the real production upload keystore to Codemagic's encrypted environment;
   no signing key is included in this repository.
2. Register `com.seedhub.app` in the Firebase project and provide its matching
   `google-services.json` through the ignored local/CI secret path if native
   Firebase services are required.
3. Configure and test Google Sign-In and native push only with the appropriate
   console credentials and provider setup.
4. Deploy the signing-certificate association for HTTPS app links, then test
   custom links, HTTPS links, authentication continuation URLs, permissions,
   and the final signed APK/AAB on Android hardware.
