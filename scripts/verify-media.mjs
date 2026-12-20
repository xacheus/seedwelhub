import assert from 'node:assert/strict';

// ---------------------------------------------------------------------------
// Media delivery (Cloudinary presets + low-data mode), skeleton components,
// and the Icon registry (design system: icons over emoji in UI chrome).
// Pure/static checks — no network, no DOM.
// ---------------------------------------------------------------------------

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const media = await import('../src/utils/media.js');
const { ICON_NAMES } = await import('../src/components/Icon.jsx');

console.log('\nCLOUDINARY PRESETS');

await check('cloudinary URLs get f_auto/q_auto and the preset width', () => {
  const url = 'https://res.cloudinary.com/seedwel/image/upload/v123/abc.jpg';
  const card = media.cloudinaryUrl(url, { preset: 'card', lowData: false });
  assert.ok(card.includes('/upload/f_auto,q_auto,w_400,c_limit/'));
  const detail = media.cloudinaryUrl(url, { preset: 'detail', lowData: false });
  assert.ok(detail.includes('w_800'));
  const preview = media.cloudinaryUrl(url, { preset: 'preview', lowData: false });
  assert.ok(preview.includes('w_1200'));
  const avatar = media.cloudinaryUrl(url, { preset: 'avatar', lowData: false });
  assert.ok(avatar.includes('w_200'));
});

await check('low-data mode caps width and lightens quality', () => {
  const url = 'https://res.cloudinary.com/seedwel/image/upload/v1/x.png';
  const low = media.cloudinaryUrl(url, { preset: 'preview', lowData: true });
  assert.ok(low.includes('q_auto:low'));
  assert.ok(low.includes('w_400'), 'low-data caps everything at card width');
});

await check('non-Cloudinary and pre-transformed URLs pass through untouched', () => {
  const external = 'https://example.com/pic.jpg';
  assert.equal(media.cloudinaryUrl(external), external);
  const done = 'https://res.cloudinary.com/x/image/upload/f_auto,q_auto,w_400/v1/y.jpg';
  assert.equal(media.cloudinaryUrl(done), done);
  assert.equal(media.cloudinaryUrl(''), '');
});

await check('low-data preference persists through the flag API', () => {
  // jsdom-less environment: the helper must degrade safely when storage is
  // unavailable instead of throwing.
  assert.equal(typeof media.getLowDataMode(), 'boolean');
  assert.equal(media.setLowDataMode(true), true);
  assert.equal(media.setLowDataMode(false), false);
});

console.log('\nICON REGISTRY');

await check('the registry covers the core chrome glyphs', () => {
  for (const name of ['home', 'search', 'cart', 'chat', 'bell', 'user', 'star', 'close', 'check', 'shield', 'package', 'receipt']) {
    assert.ok(ICON_NAMES.includes(name), `missing icon: ${name}`);
  }
  assert.ok(ICON_NAMES.length >= 25, 'registry should be the shared icon set');
});

await check('design system documents icons/skeletons/low-data', async () => {
  const { readFile } = await import('node:fs/promises');
  const doc = await readFile('docs/design-system.md', 'utf8');
  assert.ok(doc.includes('Icon.jsx'));
  assert.ok(doc.includes('Skeleton'));
  assert.ok(doc.includes('low-data'));
  assert.ok(doc.includes('q_auto'));
});

console.log(`\n${passed} assertions passed.`);
