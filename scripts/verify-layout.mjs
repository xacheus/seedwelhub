import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [css, tabs, seller, admin] = await Promise.all([
  readFile(new URL('../src/index.css', import.meta.url), 'utf8'),
  readFile(new URL('../src/components/ResponsiveTabs.jsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/pages/SellerDashboardPage.jsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/pages/admin/AdminLayout.jsx', import.meta.url), 'utf8'),
]);

let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { console.error(`  ✗ ${name}\n    ${error.message}`); process.exitCode = 1; }
}

console.log('\nRESPONSIVE NAVIGATION & GLOBAL LAYOUT GUARDS');
check('tab rows use a real horizontal scrollport and never flex-compress their labels', () => {
  assert.match(css, /\.tabs\s*\{[\s\S]*?flex-wrap:\s*nowrap[\s\S]*?overflow-x:\s*auto/);
  assert.match(css, /\.tabs__tab\s*\{[\s\S]*?flex:\s*0 0 auto[\s\S]*?white-space:\s*nowrap/);
  assert.match(css, /\.tabs__tab\s*\{[\s\S]*?min-height:\s*46px/);
});
check('overflowing tab rows expose a hint and keep a deep-linked active item in view', () => {
  assert.match(tabs, /scrollWidth > nav\.clientWidth/);
  assert.match(tabs, /Scroll or swipe horizontally to see all sections/);
  assert.match(tabs, /scrollIntoView/);
});
check('seller dashboard uses the shared responsive tab component for its long tab set', () => {
  assert.match(seller, /<ResponsiveTabs label="Seller dashboard sections"/);
  assert.match(seller, /aria-pressed=\{tab === t\.id\}/);
});
check('administrator navigation becomes an accessible, scrollable row on narrow screens', () => {
  assert.match(admin, /aria-label="Administrator sections"/);
  assert.match(admin, /admin-nav__hint/);
  assert.match(css, /@media \(max-width: 820px\) \{[\s\S]*?\.admin-nav\s*\{[\s\S]*?overflow-x:\s*auto/);
  assert.match(css, /\.admin-nav__link\s*\{[\s\S]*?flex:\s*0 0 auto/);
});
check('application surfaces allow long content and flex/grid regions to shrink without clipping text', () => {
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /\.admin-content\s*\{[^}]*min-width:\s*0/);
});

console.log(`\n${passed} responsive-layout checks passed.`);
