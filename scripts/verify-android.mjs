import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { routeFromAppUrl } from '../src/utils/deepLinks.js';
import { APP_ORIGIN } from '../src/utils/constants.js';

const root = process.cwd();
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
let passed = 0;
const check = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}\n    ${error.message}`);
    process.exitCode = 1;
  }
};

console.log('\nANDROID IDENTITY & PRODUCTION CONNECTION');
check('Capacitor uses the authorized app identity and production URL', () => {
  const config = JSON.parse(read('capacitor.config.json'));
  assert.equal(config.appId, 'com.seedhub.app');
  assert.equal(config.appName, 'SeedwelHub');
  assert.equal(config.server.url, 'https://seedwelhub.vercel.app');
  assert.equal(config.webDir, 'dist');
});
check('Gradle namespace and application ID match Capacitor', () => {
  const gradle = read('android/app/build.gradle');
  assert.match(gradle, /namespace "com\.seedhub\.app"/);
  assert.match(gradle, /applicationId "com\.seedhub\.app"/);
  assert.doesNotMatch(gradle, /com\.seedwelhub\.marketplace/);
});
check('native activity and tests use the new package', () => {
  assert.match(read('android/app/src/main/java/com/seedhub/app/MainActivity.java'), /package com\.seedhub\.app;/);
  assert.match(read('android/app/src/androidTest/java/com/seedhub/app/ExampleInstrumentedTest.java'), /assertEquals\("com\.seedhub\.app"/);
  assert.match(read('android/app/src/test/java/com/seedhub/app/ExampleUnitTest.java'), /package com\.seedhub\.app;/);
});
check('release signing variables remain configured externally', () => {
  const gradle = read('android/app/build.gradle');
  const workflow = read('codemagic.yaml');
  for (const name of ['CM_KEYSTORE_PATH', 'CM_KEYSTORE_PASSWORD', 'CM_KEY_ALIAS', 'CM_KEY_PASSWORD']) {
    assert.ok(gradle.includes(name), `missing ${name}`);
  }
  assert.ok(workflow.includes('ANDROID_KEYSTORE_BASE64'));
  assert.match(workflow, /APP_ID: com\.seedhub\.app/);
});
check('Firebase continuation origin is the production website', () => {
  assert.equal(APP_ORIGIN, 'https://seedwelhub.vercel.app');
  assert.ok(read('src/firebase/config.js').includes("projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'phiko-trading'"));
});

console.log('\nANDROID PERMISSIONS & DEEP LINKS');
check('existing and required Android permissions are declared', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  for (const permission of ['INTERNET', 'ACCESS_NETWORK_STATE', 'CAMERA', 'RECORD_AUDIO', 'ACCESS_COARSE_LOCATION', 'ACCESS_FINE_LOCATION', 'POST_NOTIFICATIONS']) {
    assert.ok(manifest.includes(`android.permission.${permission}`), `missing ${permission}`);
  }
});
check('manifest retains custom links and accepts both production hosts', () => {
  const manifest = read('android/app/src/main/AndroidManifest.xml');
  for (const value of ['seedwelhub', 'seedhub', 'seedwelhub.vercel.app', 'seedwelhub.com']) {
    assert.ok(manifest.includes(value), `missing deep-link value ${value}`);
  }
});
check('supplied assetlinks association is included for deployment', () => {
  const links = JSON.parse(read('public/.well-known/assetlinks.json'));
  assert.equal(links.length, 1);
  assert.equal(links[0].relation[0], 'delegate_permission/common.handle_all_urls');
  assert.equal(links[0].target.namespace, 'android_app');
  assert.equal(links[0].target.package_name, 'com.seedwelhub.app');
  assert.deepEqual(links[0].target.sha256_cert_fingerprints, [
    '67:13:16:CA:14:06:1D:C2:4C:FE:E0:F0:DF:FC:AA:2E:AF:B6:43:0B:2E:6E:E6:C3:70:AF:CE:AD:16:8A:01:C3',
  ]);
});
check('legacy custom deep links resolve to internal routes', () => {
  assert.equal(routeFromAppUrl('seedwelhub://marketplace'), '/marketplace');
  assert.equal(routeFromAppUrl('seedhub://product/p1?ref=share#details'), '/product/p1?ref=share#details');
  assert.equal(routeFromAppUrl('seedwelhub:messages/c1'), '/messages/c1');
});
check('Vercel and legacy HTTPS deep links resolve to internal routes', () => {
  assert.equal(routeFromAppUrl('https://seedwelhub.vercel.app/messages/c1'), '/messages/c1');
  assert.equal(routeFromAppUrl('https://seedwelhub.com/orders/o1'), '/orders/o1');
});
check('external and malformed deep links are rejected', () => {
  assert.equal(routeFromAppUrl('https://example.com/marketplace'), null);
  assert.equal(routeFromAppUrl('https://seedwelhub.vercel.app.evil.example/marketplace'), null);
  assert.equal(routeFromAppUrl('not a url'), null);
  assert.equal(routeFromAppUrl(null), null);
});

console.log(`\n${passed} Android configuration checks passed.`);
