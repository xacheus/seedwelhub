// Brand asset barrel.
// The original brand files are kept with their original filenames and simply
// re-exported under semantic names. Nothing here renames the files on disk.

// UI brands use compact WebP assets: the original mark is still displayed at
// only a few dozen pixels in most places, so the large PNG is unnecessary for
// the initial render. The PDF writer imports its original PNG directly so this
// shared barrel does not pull that asset into the startup graph.
import realLogoUi from './Reallogo-ui.webp';
import watermarkLogoUi from './wordmarklogo-ui.webp';

export const REAL_LOGO = realLogoUi;
export const WATERMARK_LOGO = watermarkLogoUi;

// Semantic, widely-used aliases.
export const BRAND_LOGO = realLogoUi;
export const BRAND_WORDMARK = watermarkLogoUi;
export const LOADING_LOGO = watermarkLogoUi;
export const WATERMARK = watermarkLogoUi;
