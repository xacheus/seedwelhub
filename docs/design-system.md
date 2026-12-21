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

## Component conventions

Prefer existing shared components in `src/components/` (`Button`, `Badge`, `ProductCard`, `ServiceCard`, `BusinessCard`, `PageState`, `Spinner`, `Image`, `Icon`, `Skeleton`, and the form classes) before adding a new visual pattern. Reuse the existing `.container`, `.page`, `.section`, `.grid`, `.card`, `.panel`, and `.form__*` layout classes. Any new component should define loading, empty, error, focus, and narrow-screen states where relevant.

### Icons, skeletons and images

- **Icons**: interface glyphs use `src/components/Icon.jsx` (inline SVG, `currentColor`), never emoji — emoji render differently per platform and break the one-marketplace identity. New surfaces must use `<Icon name="…" />`; legacy emoji are being replaced screen by screen. User-generated content (messages, reviews) keeps whatever the user typed.
- **Loading**: content blocks use `Skeleton` / `SkeletonCard` / `SkeletonGrid` (see `src/components/Skeleton.jsx`) so layout stays stable; `Spinner` is for inline/button-sized waits. `LoadingState` renders the skeleton page shape by default.
- **Images**: `Image` delivers Cloudinary assets through the presets in `src/utils/media.js` (`card` ~400px, `detail` ~800px, `preview` ~1200px, `avatar` ~200px, `f_auto,q_auto`) and honours **low-data mode** (Settings → Privacy), which caps everything at card width with `q_auto:low`.

## Content and responsive rules

- Headings use balanced wrapping; long user-entered content uses safe wrapping and must not widen a flex/grid track.
- Main content is capped by `--content-max`; use `minmax(0, 1fr)` for fluid tracks.
- Prefer content-driven responsive grids and the established 640/900/1240px breakpoints.
- Horizontal scrolling is reserved for explicit rails and wide tables; page-level horizontal overflow is a regression.
- On mobile, form controls use 16px text to avoid Android browser zoom and controls should remain comfortable to tap.
- Respect `prefers-reduced-motion` and retain a visible keyboard focus treatment.
