// Brand asset barrel.
// The original brand files are kept with their original filenames and simply
// re-exported under semantic names. Nothing here renames the files on disk.

// UI brands use compact WebP assets: the original mark is still displayed at
// only a few dozen pixels in most places, so the large PNG is unnecessary for
// the initial render. The PDF writer imports its original PNG directly so this
// shared barrel does not pull that asset into the startup graph.
import realLogoUi from './Reallogo-ui.webp';
import realLogoHero from './Reallogo-hero.webp';
import watermarkLogoUi from './wordmarklogo-ui.webp';
import wordmarkLogoDark from './wordmarklogo-dark.webp';

export const REAL_LOGO = realLogoUi;
// High-resolution rendition of the official mark for the one full-screen
// surface (the intro). Derived from the original `Reallogo.png` (512×602
// transparent WebP, ~32 KB) so the intro never upscales the 256px UI logo.
export const REAL_LOGO_HERO = realLogoHero;
export const WATERMARK_LOGO = watermarkLogoUi;
// The official SEEDWEL HUB lockup ("Buy. Sell. Manage. Grow.") reversed for
// dark surfaces: SEEDWEL + tagline in light ink, HUB + dashes in brand green.
// Derived from `wordmarklogo.png` (same artwork, recoloured; never redrawn).
export const BRAND_WORDMARK_DARK = wordmarkLogoDark;

// Semantic, widely-used aliases.
export const BRAND_LOGO = realLogoUi;
export const BRAND_WORDMARK = watermarkLogoUi;
export const LOADING_LOGO = watermarkLogoUi;
export const WATERMARK = watermarkLogoUi;
