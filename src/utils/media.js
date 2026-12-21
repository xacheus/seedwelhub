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
// Low-data mode (Settings → Account, or `setLowDataMode(true)`) caps every
// preset at the card width and requests `q_auto:low`, which is what keeps the
// app usable on metered mobile connections. Non-Cloudinary URLs pass through
// untouched — the helper never rewrites URLs it does not own.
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
export function getLowDataMode() {
  if (isSaveDataEnabled()) return true;
  try {
    return globalThis.localStorage?.getItem(LOW_DATA_KEY) === '1';
  } catch {
    return false;
  }
}

export function setLowDataMode(on) {
  try {
    if (on) globalThis.localStorage?.setItem(LOW_DATA_KEY, '1');
    else globalThis.localStorage?.removeItem(LOW_DATA_KEY);
  } catch {
    /* storage unavailable — the flag simply stays in-memory/off */
  }
  return Boolean(on);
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
  let targetWidth =
    width || (low ? PRESET_WIDTHS.card : (PRESET_WIDTHS[preset] || PRESET_WIDTHS.card));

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
export function cloudinarySrcSet(url, { preset = 'card', lowData = null } = {}) {
  const raw = String(url || '');
  if (!isCloudinary(raw)) return undefined;
  if (/[?&]f_auto|\/f_auto|q_auto/.test(raw)) return undefined;

  const low = lowData === null ? getLowDataMode() : Boolean(lowData);
  const widths = SRCSET_WIDTHS[preset] || SRCSET_WIDTHS.card;
  return widths
    .map((w) => {
      const u = raw.replace('/upload/', `/upload/${presetQualityTransform(w, low)}/`);
      return `${u} ${w}w`;
    })
    .join(', ');
}

/** Widths used by the preset — exported for tests and layout hints. */
export const MEDIA_PRESETS = { ...PRESET_WIDTHS };
