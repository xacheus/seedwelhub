// ---------------------------------------------------------------------------
// Icon — the design system's replacement for emoji glyphs in UI chrome.
//
// Emojis render differently per platform (and break the single marketplace
// identity), so interface icons are inline SVGs from this fixed registry:
// consistent stroke, one colour (currentColor), no external dependency.
//
// Rollout policy: every NEW interface surface uses <Icon name="…" />; existing
// emoji are replaced screen by screen (see docs/design-system.md). Decorative
// emoji inside user-generated content (messages, reviews) stay as they are —
// users' own words are not restyled.
// ---------------------------------------------------------------------------

const PATHS = {
  home: 'M3 11.5 12 4l9 7.5M5 10v9a1 1 0 0 0 1 1h4v-5h4v5h4a1 1 0 0 0 1-1v-9',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM21 21l-4.35-4.35',
  cart: 'M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h8.8a1 1 0 0 0 1-.8L20 8H6M9 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2ZM17 21a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z',
  chat: 'M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z',
  bell: 'M18 16v-5a6 6 0 1 0-12 0v5l-2 2h16l-2-2ZM10 20a2 2 0 0 0 4 0',
  star: 'M12 3.5l2.6 5.3 5.9.9-4.2 4.1 1 5.8-5.3-2.8-5.3 2.8 1-5.8L3.5 9.7l5.9-.9L12 3.5Z',
  heart: 'M12 20s-7-4.5-9-9a5 5 0 0 1 9-3 5 5 0 0 1 9 3c-2 4.5-9 9-9 9Z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 20a8 8 0 0 1 16 0',
  phone: 'M5 4h4l2 5-2.5 1.5a12 12 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2Z',
  video: 'M3 7a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7ZM15 10l6-3v10l-6-3',
  menu: 'M4 6h16M4 12h16M4 18h16',
  close: 'M6 6l12 12M18 6 6 18',
  check: 'M4 12.5 9 18 20 6.5',
  plus: 'M12 5v14M5 12h14',
  edit: 'M4 20h4L20 8l-4-4L4 16v4ZM14 6l4 4',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  send: 'M4 12 20 4l-4 16-4-6-8-2Z',
  paperclip: 'M21 11.5 12.5 20a5 5 0 0 1-7-7l8-8a3.5 3.5 0 1 1 5 5l-8 8a2 2 0 1 1-3-3l7.5-7.5',
  image: 'M4 5h16v14H4zM4 15l4.5-4.5 4 4L16 11l4 4M9 9.5a1 1 0 1 0 0-2 1 1 0 0 0 0 2Z',
  file: 'M6 3h8l4 4v14H6zM14 3v4h4',
  location: 'M12 21s-7-6-7-11a7 7 0 1 1 14 0c0 5-7 11-7 11ZM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Z',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3ZM9 12l2 2 4-4',
  alert: 'M12 3l9 17H3l9-17ZM12 9v5M12 17h.01',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.5 2',
  arrowUp: 'M12 19V5M5 12l7-7 7 7',
  arrowRight: 'M5 12h14M12 5l7 7-7 7',
  arrowLeft: 'M19 12H5M12 19l-7-7 7-7',
  arrowDown: 'M12 5v14M5 12l7 7 7-7',
  // Messaging chrome — professional controls for the chat surfaces.
  smile: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM9 14.5a4.5 4.5 0 0 0 6 0M9 10h.01M15 10h.01',
  mic: 'M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3ZM6 11a6 6 0 0 0 12 0M12 17v4M8.5 21h7',
  camera: 'M4 8h3l2-2.5h6L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1ZM12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z',
  play: 'M7 5l12 7-12 7V5Z',
  pause: 'M9 5v14M15 5v14',
  moreVertical: 'M12 5.5h.01M12 12h.01M12 18.5h.01',
  bellOff: 'M18 16v-5a6 6 0 0 0-8.67-5.36M6 9v7l-2 2h14M10 20a2 2 0 0 0 4 0M3 3l18 18',
  archive: 'M3 7h18v4H3zM5 11v9h14v-9M10 15h4',
  ban: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM5.6 5.6l12.8 12.8',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  pin: 'M12 17v4M8.5 3h7l-1.2 6 2.7 3.2H7l2.7-3.2L8.5 3Z',
  flag: 'M5 21V4M5 4h12l-2.2 3.7L17 11.5H5',
  reply: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 6 6v2',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 11v5M12 7.5h.01',
  settings: 'M4 7h4M12 7h8M4 17h8M16 17h4M10 4.5v5M14 14.5v5',
  package: 'M3 7.5 12 3l9 4.5v9L12 21l-9-4.5v-9ZM3 7.5 12 12l9-4.5M12 12v9',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2V3ZM9 8h6M9 12h6',
  filter: 'M4 5h16l-6 7v6l-4 2v-8L4 5Z',
  eye: 'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  lock: 'M6 11h12v9H6zM8 11V8a4 4 0 1 1 8 0v3',
  logout: 'M9 4H5v16h4M16 8l4 4-4 4M20 12H10',
};

export default function Icon({ name, size = 20, strokeWidth = 1.8, className = '', label }) {
  const d = PATHS[name];
  if (!d) return null;
  return (
    <svg
      className={`icon ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? 'img' : 'presentation'}
      aria-label={label}
      aria-hidden={label ? undefined : 'true'}
    >
      <path d={d} />
    </svg>
  );
}

/** Names available in the registry — used by tests and previews. */
export const ICON_NAMES = Object.keys(PATHS);
