import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// ---------------------------------------------------------------------------
// Opening titles (src/components/AppIntro.jsx + the intro block in index.css).
//
// The intro lives in two files that must agree with each other (JS dismissal
// timers ↔ CSS animation delays), is easy to accidentally break by editing one
// without the other, and carries real accessibility promises (skippable,
// reduced-motion bypass, no permanent lock-out). These checks pin all of it.
// Static checks only — no browser, no network.
// ---------------------------------------------------------------------------

const [intro, css, main, assets, readme, design] = await Promise.all([
  readFile(new URL('../src/components/AppIntro.jsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/index.css', import.meta.url), 'utf8'),
  readFile(new URL('../src/main.jsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/assets/index.js', import.meta.url), 'utf8'),
  readFile(new URL('../README.md', import.meta.url), 'utf8'),
  readFile(new URL('../docs/design-system.md', import.meta.url), 'utf8'),
]);

let passed = 0;
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (error) { console.error(`  ✗ ${name}\n    ${error.message}`); process.exitCode = 1; }
}

// The stylesheet block that belongs to the intro.
const introCss = css.slice(css.indexOf('/* ---------- App intro (cinematic opening titles)'), css.indexOf('/* ---------- Animations ----------'));

console.log('\nOPENING TITLES — TIMELINE CONTRACT');

check('the timeline is a frozen object exposing every phase plus derived totals', () => {
  const m = intro.match(/const LEAVE_AT = (\d+);[\s\S]*?const FADE_MS = (\d+);[\s\S]*?export const INTRO_TIMELINE = Object\.freeze\(\{([\s\S]*?)\}\);/);
  assert.ok(m, 'INTRO_TIMELINE declaration not found');
  const [, leave, fade, body] = m;
  assert.equal(Number(leave) > 0, true);
  assert.equal(Number(fade) > 0, true);
  // Every field is a number (no later mutation attempts, which would throw on a frozen object).
  assert.doesNotMatch(intro, /INTRO_TIMELINE\.\w+\s*=/, 'timeline must not be mutated after freezing');
  for (const key of ['presents', 'slam', 'wordmark', 'sheen', 'pitch', 'leave', 'fade', 'total']) {
    assert.match(body, new RegExp(`\\b${key}:`), `missing timeline field ${key}`);
  }
  assert.match(body, /total:\s*LEAVE_AT \+ FADE_MS/);
});

check('the sequence plays in a deliberate order and the leave point holds the end card briefly', () => {
  // Timeline fields are literals or references to the LEAVE_AT / FADE_MS consts.
  const num = (key) => {
    const m = intro.match(new RegExp(`\\b${key}:\\s*(\\w+)`));
    assert.ok(m, `timeline field ${key} missing`);
    if (/^\d+$/.test(m[1])) return Number(m[1]);
    const ref = intro.match(new RegExp(`const ${m[1]} = (\\d+);`));
    assert.ok(ref, `timeline field ${key} references unknown const ${m[1]}`);
    return Number(ref[1]);
  };
  const order = ['presents', 'slam', 'wordmark', 'sheen', 'pitch', 'leave'];
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(num(order[i]) > num(order[i - 1]), `${order[i]} must start after ${order[i - 1]}`);
  }
  // Logo and wordmark need enough screen time to actually read.
  assert.ok(num('wordmark') - num('slam') >= 800, 'wordmark should follow the logo slam');
  assert.ok(num('pitch') - num('wordmark') >= 700, 'the lockup should breathe before the pitch line');
  assert.ok(num('leave') - num('pitch') >= 1200, 'end card should hold long enough to read');
});

check('CSS delays come from the JS-written custom properties (single source of truth)', () => {
  assert.match(intro, /'--intro-presents': `\$\{INTRO_TIMELINE\.presents\}ms`/);
  assert.match(intro, /'--intro-slam': `\$\{INTRO_TIMELINE\.slam\}ms`/);
  assert.match(intro, /'--intro-wordmark': `\$\{INTRO_TIMELINE\.wordmark\}ms`/);
  assert.match(intro, /'--intro-sheen': `\$\{INTRO_TIMELINE\.sheen\}ms`/);
  assert.match(intro, /'--intro-pitch': `\$\{INTRO_TIMELINE\.pitch\}ms`/);
  assert.match(intro, /'--intro-total': `\$\{INTRO_TIMELINE\.total\}ms`/);
  assert.match(intro, /'--intro-fade': `\$\{INTRO_TIMELINE\.fade\}ms`/);
  assert.match(introCss, /\.app-intro \{[\s\S]*?--intro-/);
  // No hard-coded intro delays may creep back in: any `animation:` that holds
  // its end state (`both`) may carry a literal duration but its delay must be
  // one of the --intro-* custom properties (or a calc() of them).
  const animations = introCss.match(/animation:[^;]+;/g) || [];
  assert.ok(animations.length >= 8, 'expected the intro choreography to exist');
  for (const decl of animations) {
    if (!/\bboth;/.test(decl)) continue;
    const withoutVars = decl.replace(/var\([^)]*\)/g, ' ');
    const times = withoutVars.match(/\b\d*\.?\d+(?:ms|s)\b/g) || [];
    assert.ok(times.length <= 1, `animation delay must come from --intro-* in: ${decl.trim()}`);
  }
});

check('delayed-animation fill modes never paint a visible frame before the delay elapses', () => {
  // `both`/`backwards` apply the 0% keyframe during the delay. introPulse is
  // the only keyframe whose 0% state is visible (the shock ring), so it must
  // use `forwards`.
  const pulse = introCss.match(/\.app-intro__pulse \{[\s\S]*?\}/);
  assert.ok(pulse, 'pulse rule missing');
  assert.match(pulse[0], /animation: introPulse [^;]*forwards;/);
  assert.doesNotMatch(pulse[0], /animation: introPulse [^;]*\bboth;/);
});

check('the progress bar spans the whole intro and the CSS fade matches the JS fade', () => {
  assert.match(introCss, /animation:\s*introProgress var\(--intro-total\) linear both;/);
  assert.match(introCss, /transition:\s*\n?\s*opacity var\(--intro-fade, \d+ms\) ease/);
  const cssFade = Number((introCss.match(/opacity var\(--intro-fade, (\d+)ms\)/) || [])[1]);
  const jsFade = Number((intro.match(/const FADE_MS = (\d+);/) || [])[1]);
  assert.equal(cssFade, jsFade, 'index.css fallback fade must equal FADE_MS in AppIntro.jsx');
});

check('the dismissal timers start on the first painted frame so JS and CSS stay in sync', () => {
  assert.match(intro, /requestAnimationFrame\(\(\) => \{[\s\S]*?requestAnimationFrame\(\(\) => \{[\s\S]*?setTimeout\(\(\) => setLeaving\(true\), INTRO_TIMELINE\.leave\)[\s\S]*?setTimeout\(finish, INTRO_TIMELINE\.total\)/);
  assert.match(intro, /setTimeout\(finish, INTRO_TIMELINE\.fade\)/, 'skipping fades for the same duration, then finishes');
});

console.log('\nOPENING TITLES — BRAND ASSETS');

check('the intro uses the official mark and the official wordmark lockup at high resolution', () => {
  assert.match(intro, /import \{ REAL_LOGO_HERO, BRAND_WORDMARK_DARK \} from '\.\.\/assets';/);
  assert.match(assets, /import realLogoHero from '\.\/Reallogo-hero\.webp';/);
  assert.match(assets, /export const REAL_LOGO_HERO = realLogoHero;/);
  assert.match(assets, /import wordmarkLogoDark from '\.\/wordmarklogo-dark\.webp';/);
  assert.match(assets, /export const BRAND_WORDMARK_DARK = wordmarkLogoDark;/);
  // Alt text carries the accessible name; the artwork itself is never redrawn.
  assert.match(intro, /alt="Seedwel Hub — Buy\. Sell\. Manage\. Grow\."/);
  assert.match(intro, /<h1 className="app-intro__wordmark">/);
});

check('the intro does not fall back to text-only brand approximations', () => {
  assert.doesNotMatch(intro, /<h1 className="app-intro__wordmark">SEEDWEL HUB<\/h1>/);
  assert.match(intro, /A marketplace built for connection and growth\./);
  // The mark keeps its aspect ratio (512×602) so it is never stretched.
  assert.match(intro, /width="256"[\s\S]*?height="301"/);
  // React 18 wants the lowercase DOM attribute.
  assert.match(intro, /fetchpriority="high"/);
  assert.doesNotMatch(intro, /fetchPriority=/, 'React 18 warns on camelCase fetchPriority');
});

console.log('\nOPENING TITLES — ACCESSIBILITY & LIFECYCLE');

check('the overlay is a modal dialog announcing itself and starts with the Skip button focused', () => {
  assert.match(intro, /role="dialog"/);
  assert.match(intro, /aria-modal="true"/);
  assert.match(intro, /aria-label="Seedwel Home intro"|aria-label="Seedwel Hub opening titles"/);
  assert.match(intro, /skipRef\.current\?\.focus\(\{ preventScroll: true \}\)/);
  assert.match(intro, /<button[\s\S]*?className="app-intro__skip"[\s\S]*?Skip intro/);
});

check('the intro can be dismissed by button, click/tap and keyboard — without hijacking browser shortcuts', () => {
  assert.match(intro, /onClick=\{skip\}/);
  assert.match(intro, /window\.addEventListener\('keydown', onKey\)/);
  assert.match(intro, /if \(event\.altKey \|\| event\.ctrlKey \|\| event\.metaKey\) return false;/);
  assert.match(intro, /'Tab'/);
  assert.match(intro, /event\.preventDefault\(\);\s*\n\s*skip\(\);/);
  // Tab is trapped on the dialog's only control instead of entering the app behind it.
  assert.match(intro, /if \(event\.key === 'Tab'\) \{[\s\S]*?event\.preventDefault\(\);[\s\S]*?skipRef\.current\?\.focus\(\{ preventScroll: true \}\);/);
  assert.match(introCss, /\.app-intro__skip \{[\s\S]*?min-height: 4[0-9]px/);
});

check('background scrolling is blocked with listeners, not overflow (no scrollbar layout shift)', () => {
  assert.match(intro, /window\.addEventListener\('wheel', blockScroll, \{ passive: false \}\)/);
  assert.match(intro, /window\.addEventListener\('touchmove', blockScroll, \{ passive: false \}\)/);
  assert.match(intro, /window\.removeEventListener\('wheel', blockScroll\)/);
  assert.match(intro, /window\.removeEventListener\('touchmove', blockScroll\)/);
  assert.doesNotMatch(css, /intro-active/);
  assert.doesNotMatch(intro, /intro-active/);
});

check('the intro honours prefers-reduced-motion and the once-per-session guard at mount time', () => {
  assert.match(main, /prefersReducedMotion\(\)/);
  assert.match(main, /\(prefers-reduced-motion: reduce\)/);
  assert.match(main, /introSeenThisSession\(\) \|\| !isHomePath\(\) \|\| prefersReducedMotion\(\)/);
  assert.match(main, /addEventListener\('change', onChange\)/, 'reduced motion is watched live');
  assert.match(intro, /window\.matchMedia\?\.\('\(prefers-reduced-motion: reduce\)'\)\.matches/);
  // Deep links (share / order / message / verification destinations) skip it.
  assert.match(main, /window\.location\.pathname === '\/'/);
});

check('the intro stays only on the home route and never traps the app when storage is blocked', () => {
  assert.match(main, /sessionStorage\.getItem\(INTRO_SEEN_KEY\) === 'true'/);
  assert.match(main, /catch \{\s*\n?\s*return false;\s*\n?\s*\}/);
  assert.match(intro, /onDoneRef\.current\?\.\(\)/);
  assert.match(intro, /if \(doneRef\.current\) return;/);
  assert.match(intro, /clearTimers\(\)/);
});

console.log('\nOPENING TITLES — RESPONSIVE RULES & DOCS');

check('the intro CSS defines narrow-screen and short-landscape rules with no horizontal overflow', () => {
  assert.match(introCss, /@media \(max-width: 640px\) \{[\s\S]*?\.app-intro__wordmark \{ width: min\(86vw, 420px\); \}/);
  assert.match(introCss, /@media \(max-height: 480px\) \{[\s\S]*?\.app-intro__crest \{ width: clamp\(96px, 30vh, 150px\);/);
  // The skip button sits in the bottom bar on the left, clear of the stage copy.
  assert.match(introCss, /\.app-intro__skip \{[\s\S]*?left: max\(16px, env\(safe-area-inset-left, 0px\)\)[\s\S]*?bottom: max\(14px, env\(safe-area-inset-bottom, 0px\)\)/);
  assert.match(introCss, /overflow: hidden;/);
});

check('documentation describes the opening titles and the design-system note stays accurate', () => {
  assert.match(readme, /Opening titles|opening titles/);
  assert.match(readme, /AppIntro/);
  assert.match(design, /AppIntro|opening titles|intro/i);
});

console.log(`\n${passed} intro checks passed.`);
