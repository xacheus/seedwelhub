# Seedwel Hub design system

Seedwel Hub's interface should continue to use one marketplace identity: the existing Seedwel mark, evergreen green, and deep navy. Do not introduce unrelated page-level palettes or replace the official logo with text-only approximations.

## Global tokens

The canonical tokens live in `src/index.css` under `:root`:

- `--green`, `--green-dark`, `--green-soft`: primary action, positive emphasis, and soft brand surfaces.
- `--navy`, `--navy-800`, `--navy-soft`: headings, navigation, and secondary surfaces.
- `--text`, `--text-muted`, `--border`, `--bg`, `--surface`: readable neutrals and surfaces.
- `--radius-sm`, `--radius`, `--radius-lg`, `--shadow-sm`, `--shadow`, `--shadow-lg`: shared component shape and elevation.
- `--type-*`, `--space-section`, `--content-max`, `--focus-ring`: responsive type, rhythm, content bounds, and accessible interaction.
- `--brand-*` aliases provide semantic names for new components without changing established styles.

## Brand motion

The opening titles (`src/components/AppIntro.jsx` + the `App intro` block in
`src/index.css`) are the one full-screen brand moment. They use the official
Seedwel mark and the official SEEDWEL HUB lockup (never text-only stand-ins),
recoloured only for the dark surface, and take their timing from the
`INTRO_TIMELINE` tokens shared with CSS (`--intro-*`). Any change to them must
keep the sequence skippable (Skip button, click/tap, any key), bypassed for
`prefers-reduced-motion`, and limited to the home route once per session —
`scripts/verify-intro.mjs` enforces those promises.

The shared interface motion layer lives at the end of `src/index.css`: short
route entrances, staggered marketplace cards, image zoom and small header /
button / hero hover responses. The fixed chat workspace is excluded from route
entrances. The cart badge is keyed by its count so it can pop when the count
changes. New motion uses the `--motion-*` timing tokens and is wrapped in
`prefers-reduced-motion: no-preference`; reduced-motion users keep the existing
instant/accessible behaviour.

## Component conventions

Prefer existing shared components in `src/components/` (`Button`, `Badge`, `ProductCard`, `ServiceCard`, `BusinessCard`, `PageState`, `Spinner`, `Image`, `Icon`, `Skeleton`, and the form classes) before adding a new visual pattern. Reuse the existing `.container`, `.page`, `.section`, `.grid`, `.card`, `.panel`, and `.form__*` layout classes. Any new component should define loading, empty, error, focus, and narrow-screen states where relevant.

### Icons, skeletons and images

- **Icons**: interface glyphs use `src/components/Icon.jsx` (inline SVG, `currentColor`), never emoji — emoji render differently per platform and break the one-marketplace identity. New surfaces must use `<Icon name="…" />`. Plain strings cannot hold SVG, so toast messages and notification titles carry no glyph, and stored message previews are drawn through `src/components/chat/PreviewText.jsx`, which swaps the leading type emoji for an icon. User-generated content (messages, reviews) keeps whatever the user typed.
- **Loading**: content blocks use `Skeleton` / `SkeletonCard` / `SkeletonGrid` (see `src/components/Skeleton.jsx`) so layout stays stable; `Spinner` is for inline/button-sized waits. `LoadingState` renders the skeleton page shape by default.
- **Images**: `Image` delivers Cloudinary assets through the presets in `src/utils/media.js` — normal presets are `card 400` (400px), `detail 800` (800px), `preview 1200` (1200px) and `avatar 200` (200px) (`f_auto,q_auto`) — and honours **low-data mode** (Settings → Privacy). In low-data mode every preset requests `q_auto:low` and shrinks width in BOTH `src` and `srcSet`:
  - `card`, `detail` and `preview` are capped at **400px** (`w_400`), and low-data `srcSet` candidates stay ≤400px (never `w_800` or `w_1200`).
  - `avatar` in low-data defaults to **96px** and never exceeds **200px** (`srcSet` only 64px / 96px).
  - Preference override: `setLowDataMode(true)` stores `'1'` (on), `setLowDataMode(false)` stores `'0'` (explicit **off**, which overrides the browser's Save-Data flag); with no stored value, low-data follows `navigator.connection.saveData`. `Image` subscribes to `lowdatachange` events so already-mounted images swap immediately.
- **Lazy loading & priority**: `<Image>` uses `loading="lazy"` and `decoding="async"` by default; `priority` (`loading="eager"`, `fetchPriority="high"`) is only for above-the-fold images such as the product detail main photo (`preset="detail"`, `priority`). Cards, thumbnails and profile logos use `card` / `avatar` presets.
- **Galleries, lightboxes & hero/promo banners**:
  - `ImageLightbox` renders the main stage image with `cloudinaryUrl(img, { preset: 'preview' })` (1200px normally, ≤400px in low-data) and tiny thumbnail renditions (`preset: 'card'`, `width: 120`), both lazy + async decoding.
  - `BannerCarousel` keeps the bundled local brand slides' exact `imageSmall` (`960w`) / `image` (`1600w`) `srcSet`, but serves seller promotional banner images (Cloudinary uploads without `imageSmall`) via `cloudinaryUrl(..., { preset: 'detail' })` (400px in low-data) instead of raw full-size originals.
  - Seller promotion cards on HomePage and DealsPage transform `promo.image` with `cloudinaryUrl(promo.image, { preset: 'card' })` + card `srcSet` (plain lazy `<img>`, never raw multi-megabyte originals).
  - Chat video bubbles/previews (`src/components/chat/ChatVideo.jsx`) use `preload={lowData ? 'none' : 'metadata'}` so threads in low-data mode never preload video data.
  - Business storefront logos in the header avatar use `preset="avatar"`.
- **Media uploads (`src/cloudinary/upload.js`)**: large raster JPEG/PNG/WebP images (≥400 KB) uploaded to Cloudinary `image` resources are first downscaled on the phone to ≤1600px on the long edge and encoded to WebP (`q ≈ 0.78`). GIF, SVG, HEIC, small images (<400 KB), videos and documents are skipped. Validation of the original file stays unchanged (10MB image limit still enforced before compressing), no `folder` is sent to Cloudinary, and if decoding/canvas encoding fails or is unavailable the original file uploads silently.

## Content and responsive rules

- Headings use balanced wrapping; long user-entered content uses safe wrapping and must not widen a flex/grid track.
- Main content is capped by `--content-max`; use `minmax(0, 1fr)` for fluid tracks.
- Prefer content-driven responsive grids and the established 640/900/1240px breakpoints.
- Horizontal scrolling is reserved for explicit rails and wide tables; page-level horizontal overflow is a regression.
- On mobile, form controls use 16px text to avoid Android browser zoom and controls should remain comfortable to tap.
- Home sections hidden at ≤640px (`.hero .banner-carousel`, `.hero__stats`, `.home-secondary-section` blocks like Popular services, and `.logo-marquee`) are also skipped by the HomePage's mobile data loader — keep CSS visibility and query gating aligned when adding new mobile-hidden sections.
- Respect `prefers-reduced-motion` and retain a visible keyboard focus treatment.
