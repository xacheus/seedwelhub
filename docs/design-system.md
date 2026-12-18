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

## Component conventions

Prefer existing shared components in `src/components/` (`Button`, `Badge`, `ProductCard`, `ServiceCard`, `BusinessCard`, `PageState`, `Spinner`, `Image`, and the form classes) before adding a new visual pattern. Reuse the existing `.container`, `.page`, `.section`, `.grid`, `.card`, `.panel`, and `.form__*` layout classes. Any new component should define loading, empty, error, focus, and narrow-screen states where relevant.

## Content and responsive rules

- Headings use balanced wrapping; long user-entered content uses safe wrapping and must not widen a flex/grid track.
- Main content is capped by `--content-max`; use `minmax(0, 1fr)` for fluid tracks.
- Prefer content-driven responsive grids and the established 640/900/1240px breakpoints.
- Horizontal scrolling is reserved for explicit rails and wide tables; page-level horizontal overflow is a regression.
- On mobile, form controls use 16px text to avoid Android browser zoom and controls should remain comfortable to tap.
- Respect `prefers-reduced-motion` and retain a visible keyboard focus treatment.
