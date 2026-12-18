# Android builds and release signing

The Android project is Capacitor-managed. The stable application ID is `com.seedwelhub.marketplace`; do not change it for an update to an installed app. Keep the native source in `android/` and the generated web output in `dist/` (ignored by Git).

## Local workflow

```sh
npm ci
npm run verify
npm run android:sync
# With Java 17 and Android SDK installed:
npm run android:debug
npm run android:release
```

`android:release` produces `android/app/build/outputs/apk/release/app-release.apk` and `android/app/build/outputs/bundle/release/app-release.aab`. Local release outputs are unsigned unless all release signing environment variables are present.

## Codemagic

`codemagic.yaml` builds and verifies the web app, syncs Capacitor, then runs `assembleRelease bundleRelease`. It publishes APK and AAB artifacts. The workflow intentionally does not pin an `instance_type`; Codemagic selects its default machine instead of requiring a machine tier that may not be included in a Personal Account billing plan. If Codemagic still reports that its default machine is unavailable, the account owner must enable a compatible machine/billing tier in Codemagic before a build can start. An unsigned release is suitable for CI/build validation only, not distribution through Google Play.

For signed releases, store these values in Codemagic's encrypted environment variables (never in Git):

- `ANDROID_KEYSTORE_BASE64`: base64-encoded upload keystore.
- `CM_KEYSTORE_PASSWORD`
- `CM_KEY_ALIAS`
- `CM_KEY_PASSWORD`

The workflow decodes the keystore into the temporary build directory with restrictive file permissions. Gradle validates that signing is either fully configured or not configured at all. The keystore is not bundled as an artifact.

## Current external setup required

- Add the real production upload keystore to Codemagic's encrypted environment before distribution. No signing key is included in this repository.
- Firebase Cloud Messaging on native Android is not enabled until the production `google-services.json`, matching Firebase Android app registration, and native messaging integration are provisioned. Do not treat browser FCM support as proof that native push notifications work.
- Custom URI links use the `seedwelhub://` scheme. Verified HTTPS app links require a production-domain `assetlinks.json` and Android signing certificate association.
- Camera and microphone runtime flows need testing on physical Android hardware. Manifest declarations alone do not grant runtime permission.
