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

export function getLowDataMode() {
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

/**
 * Build the delivered URL for a stored image.
 *
 * @param {string} url      stored (upload) URL
 * @param {object} [opts]
 * @param {'card'|'detail'|'preview'|'avatar'} [opts.preset]
 * @param {number} [opts.width]  explicit override (used by low-data capping)
 * @returns {string}
 */
export function cloudinaryUrl(url, { preset = 'card', width = null, lowData = null } = {}) {
  const raw = String(url || '');
  if (!raw || !raw.includes('res.cloudinary.com') || !raw.includes('/upload/')) return raw;
  // Never double-transform a URL that already carries delivery flags.
  if (/[?&]f_auto|\/f_auto|q_auto/.test(raw)) return raw;

  const low = lowData === null ? getLowDataMode() : Boolean(lowData);
  const targetWidth = width || (low ? PRESET_WIDTHS.card : PRESET_WIDTHS[preset] || PRESET_WIDTHS.card);
  const quality = low ? 'q_auto:low' : 'q_auto';
  const transform = `f_auto,${quality},w_${targetWidth},c_limit`;

  return raw.replace('/upload/', `/upload/${transform}/`);
}

/** Widths used by the preset — exported for tests and layout hints. */
export const MEDIA_PRESETS = { ...PRESET_WIDTHS };
