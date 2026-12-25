// Verification runner.
//
// Everything executes through Vite so the app's own module resolution applies.
// The workflow suite additionally swaps the Firestore SDK for an in-memory mock
// (scripts/firestore-mock.mjs), letting the real service layer run end-to-end
// without a live Firebase project.
//
//   npm run verify
import { createServer } from 'vite';
import path from 'node:path';

const root = process.cwd();

// Suites that run against the real modules.
const UNIT_SUITES = [
  '/scripts/verify-documents.mjs',
  '/scripts/verify-email.mjs',
  '/scripts/verify-auth.mjs',
  '/scripts/verify-password-reset.mjs',
  '/scripts/verify-brevo.mjs',
  '/scripts/verify-otp.mjs',
  '/scripts/verify-reset-password.mjs',
  '/scripts/verify-message-email.mjs',
  '/scripts/verify-checkout.mjs',
  '/scripts/verify-email-templates.mjs',
  '/scripts/verify-media.mjs',
  '/scripts/verify-android.mjs',
  '/scripts/verify-layout.mjs',
  '/scripts/verify-intro.mjs',
  '/scripts/verify-navigation.mjs',
  '/scripts/verify-routing.mjs',
  '/scripts/verify-security.mjs',
  '/scripts/verify-promotions.mjs',
  '/scripts/verify-render.mjs',
  '/scripts/verify-commerce.mjs',
  '/scripts/verify-vercel.mjs',
];

// Suites that need the Firestore mock swapped in.
const FLOW_SUITES = [
  '/scripts/verify-flows.mjs',
  '/scripts/verify-order-lifecycle.mjs',
  '/scripts/verify-inventory-reviews.mjs',
  '/scripts/verify-admin.mjs',
  '/scripts/verify-chat-cards.mjs',
  '/scripts/verify-support.mjs',
  '/scripts/verify-messaging.mjs',
  '/scripts/verify-messaging-upgrade.mjs',
  '/scripts/verify-groups.mjs',
  '/scripts/verify-lowdata.mjs',
];

// Integration mount of the real ChatWorkspace against the mock Firestore.
// Unlike the flow suites this one imports jsdom from node_modules, so it runs
// without `ssr.noExternal` (bundling jsdom's CommonJS source breaks it).
const WORKSPACE_SUITES = ['/scripts/verify-chat-workspace.mjs'];

const banner = (name) => {
  const label = name.replace('/scripts/verify-', '').replace('.mjs', '').toUpperCase();
  console.log(`\n${'═'.repeat(58)}\n${label}\n${'═'.repeat(58)}`);
};

async function runWith(suites, config) {
  const server = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true, include: [] },
    logLevel: 'error',
    ...config,
    // Router 7's CommonJS compatibility wrapper confuses Vite's SSR module
    // runner. Tests load the exact ESM distribution that the production build
    // resolves in browsers.
    resolve: {
      ...config.resolve,
      alias: [
        {
          find: /^react-router-dom$/,
          replacement: path.resolve(root, 'node_modules/react-router-dom/dist/index.mjs'),
        },
        ...(config.resolve?.alias || []),
      ],
    },
  });
  try {
    for (const suite of suites) {
      banner(suite);
      await server.ssrLoadModule(suite);
    }
  } finally {
    await server.close();
  }
}

const mockAlias = [{
  find: /^.*\/firebase\/firestore(\.js)?$/,
  replacement: path.resolve(root, 'scripts/firestore-mock.mjs'),
}];

await runWith(UNIT_SUITES, {});
await runWith(FLOW_SUITES, {
  resolve: { alias: mockAlias },
  ssr: { noExternal: true },
});
await runWith(WORKSPACE_SUITES, {
  resolve: { alias: mockAlias },
});

if (process.exitCode) console.error('\n✗ Some checks failed.\n');
else console.log('\n✓ All verification suites passed.\n');
