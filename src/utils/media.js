// ---------------------------------------------------------------------------
// Media delivery: Cloudinary transforms + low-data mode.
//
// Every uploaded image is served through Cloudinary with automatic format and
// quality (`f_auto,q_auto`) at a preset width, so cards never ship the original
// multi-megabyte upload:
//
//   card     ~400px   product/service/business cards, thumbnails
//   detail   ~800px   product & profile detail images
//   preview  ~1200px  lightbox / gallery previews
//   avatar   ~200px   profile photos
//
// Low-data mode (Settings → Privacy, or `setLowDataMode(true)`, or the browser's
// Save-Data flag when the user hasn't explicitly opted out) requests tiny
// `q_auto:low` renditions AND caps srcSet widths:
//   card / detail / preview <= 400px (w_400)
//   avatar <= 200px (default 96px)
// Non-Cloudinary URLs pass through untouched — the helper never rewrites URLs
// it does not own.
// ---------------------------------------------------------------------------

const PRESET_WIDTHS = {
  card: 400,
  detail: 800,
  preview: 1200,
  avatar: 200,
};

const LOW_DATA_KEY = 'seedwel.lowData';

/**
 * Read the Network Information API connection object defensively. It is
 * vendor-prefixed and absent on many browsers, so every caller must treat a
 * missing value as "unknown" rather than assuming a fast link.
 */
function getConnection() {
  try {
    if (typeof navigator === 'undefined') return null;
    return (
      navigator.connection ||
      navigator.mozConnection ||
      navigator.webkitConnection ||
      null
    );
  } catch {
    return null;
  }
}

/** True when the OS/browser has flagged the connection as metered (Save-Data). */
export function isSaveDataEnabled() {
  const conn = getConnection();
  return Boolean(conn && conn.saveData);
}

/** Best-effort effective connection type ('slow-2g' … '4g'), or '' if unknown. */
export function getEffectiveConnectionType() {
  const conn = getConnection();
  return (conn && conn.effectiveType) || '';
}

/**
 * Low-data mode is ON when the user has toggled it in Settings OR the platform
 * reports a metered connection via the Save-Data header/setting. Honouring
 * Save-Data means the app automatically thins images for anyone on a capped
 * plan without them having to find the toggle — the core of "low data dependent".
 */
// Event emitted whenever the user toggles low-data mode so mounted <Image>s and
// chat videos switch renditions immediately without a page reload.
export const LOW_DATA_EVENT = 'seedwel:lowdatachange';
export { LOW_DATA_KEY };

// Fallback for environments without localStorage (SSR, jsdom-less node tests).
let memoryOverride = null;

function getStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
  } catch {
    /* storage blocked (private mode / opaque origin) */
  }
  return null;
}

/**
 * Explicit override semantics:
 *   stored `'1'` (or memory override `true`) -> always ON
 *   stored `'0'` (or memory override `false`) -> always OFF, EVEN when the
 *     browser's Save-Data header is set (explicit user choice wins)
 *   key absent / unset -> follow `navigator.connection.saveData`
 */
export function getLowDataMode() {
  const store = getStorage();
  if (store) {
    try {
      const value = store.getItem(LOW_DATA_KEY);
      if (value === '1') return true;
      if (value === '0') return false;
      // Key absent -> follow platform Save-Data preference.
      return isSaveDataEnabled();
    } catch {
      /* storage threw — fall back to memory override */
    }
  }
  if (memoryOverride !== null) return memoryOverride;
  return isSaveDataEnabled();
}

export function setLowDataMode(on) {
  const enabled = Boolean(on);
  memoryOverride = enabled;
  try {
    const store = getStorage();
    if (store) store.setItem(LOW_DATA_KEY, enabled ? '1' : '0');
  } catch {
    /* storage unavailable — memoryOverride still honours this session */
  }
  try {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      const Ev = window.CustomEvent || globalThis.CustomEvent;
      if (Ev) window.dispatchEvent(new Ev(LOW_DATA_EVENT, { detail: enabled }));
    }
  } catch {
    /* event notification is best-effort */
  }
  return enabled;
}

/** Subscribe to low-data changes (local toggle or cross-tab storage event). */
export function subscribeLowData(callback) {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  const handler = () => callback(getLowDataMode());
  const storageHandler = (event) => {
    if (!event || event.key === LOW_DATA_KEY || event.key === null) handler();
  };
  window.addEventListener(LOW_DATA_EVENT, handler);
  window.addEventListener('storage', storageHandler);
  return () => {
    window.removeEventListener(LOW_DATA_EVENT, handler);
    window.removeEventListener('storage', storageHandler);
  };
}

// Widths offered in a responsive srcSet for each preset (low → high). The
// browser picks the smallest that satisfies the rendered size × device pixel
// ratio, so small/low-DPR screens never download an oversized rendition.
const SRCSET_WIDTHS = {
  card: [200, 400],
  detail: [400, 800],
  preview: [800, 1200],
  avatar: [96, 200],
};

// In low-data mode srcSet MUST actually shrink — never emit w_800 or w_1200.
const LOW_SRCSET_WIDTHS = {
  card: [200, 400],
  detail: [200, 400],
  preview: [240, 400],
  avatar: [64, 96],
};

// Default `sizes` hints so the browser can choose correctly before layout.
export const MEDIA_SIZES = {
  card: '(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw',
  detail: '(max-width: 768px) 100vw, 50vw',
  preview: '100vw',
  avatar: '48px',
};

function isCloudinary(url) {
  const raw = String(url || '');
  return raw.includes('res.cloudinary.com') && raw.includes('/upload/');
}

function presetQualityTransform(width, low) {
  const quality = low ? 'q_auto:low' : 'q_auto';
  return `f_auto,${quality},w_${width},c_limit`;
}

/**
 * Build the delivered URL for a stored image.
 *
 * @param {string} url      stored (upload) URL
 * @param {object} [opts]
 * @param {'card'|'detail'|'preview'|'avatar'} [opts.preset]
 * @param {number} [opts.width]  explicit override (used by low-data capping)
 * @param {boolean} [opts.lowData]  force low-data on/off (defaults to current mode)
 * @returns {string}
 */
export function cloudinaryUrl(url, { preset = 'card', width = null, lowData = null } = {}) {
  const raw = String(url || '');
  if (!isCloudinary(raw)) return raw;
  // Never double-transform a URL that already carries delivery flags.
  if (/[?&]f_auto|\/f_auto|q_auto/.test(raw)) return raw;

  const low = lowData === null ? getLowDataMode() : Boolean(lowData);
  const presetW = PRESET_WIDTHS[preset] || PRESET_WIDTHS.card;
  const baseWidth = width != null && Number(width) > 0 ? Math.round(Number(width)) : (low ? (preset === 'avatar' ? 96 : 400) : presetW);
  let targetWidth = low
    ? Math.min(preset === 'avatar' ? 200 : 400, baseWidth)
    : baseWidth;

  // Even with low-data OFF, a barely-there link (2G / slow-2G) should not pull
  // the full-width rendition — drop it to the card size so the page still loads.
  const eff = getEffectiveConnectionType();
  if (!low && (eff === 'slow-2g' || eff === '2g')) {
    targetWidth = Math.min(targetWidth, PRESET_WIDTHS.card);
  }

  const transform = presetQualityTransform(targetWidth, low);
  return raw.replace('/upload/', `/upload/${transform}/`);
}

/**
 * Responsive srcSet for a Cloudinary image, or `undefined` for non-Cloudinary
 * URLs (which the caller should not try to rewrite). Lets the browser fetch the
 * smallest rendition that fits the layout + device pixel ratio.
 *
 * @param {string} url
 * @param {object} [opts]
 * @param {'card'|'detail'|'preview'|'avatar'} [opts.preset]
 * @param {boolean} [opts.lowData]
 * @returns {string|undefined}
 */
export function cloudinarySrcSet(url, { preset = 'card', lowData = null, width = null } = {}) {
  const raw = String(url || '');
  if (!isCloudinary(raw)) return undefined;
  if (/[?&]f_auto|\/f_auto|q_auto/.test(raw)) return undefined;

  const low = lowData === null ? getLowDataMode() : Boolean(lowData);
  const cap = preset === 'avatar' ? 200 : 400;
  let widths = low ? (LOW_SRCSET_WIDTHS[preset] || LOW_SRCSET_WIDTHS.card) : (SRCSET_WIDTHS[preset] || SRCSET_WIDTHS.card);
  if (width != null && Number(width) > 0) {
    const w = Math.round(Number(width));
    const finalW = low ? Math.min(cap, w) : w;
    widths = Array.from(new Set([Math.max(32, Math.round(finalW / 2)), finalW]))
      .map((x) => (low ? Math.min(cap, x) : x));
  }
  return widths
    .map((w) => {
      const u = raw.replace('/upload/', `/upload/${presetQualityTransform(w, low)}/`);
      return `${u} ${w}w`;
    })
    .join(', ');
}

/** Widths used by the preset — exported for tests and layout hints. */
export const MEDIA_PRESETS = { ...PRESET_WIDTHS };
