import Icon from '../Icon';

// Message previews are stored as plain strings (conversation `lastMessage`,
// `replyPreview`, notification bodies), where a leading emoji marks the message
// type — see messagePreview() in utils/chat.js. Screens show the matching icon
// instead. Markers are matched strictly so a person's own words stay untouched.
const MARKERS = [
  [/^📷 (?=Photo\b)/u, 'camera'],
  [/^🎥 (?=Video\b)/u, 'video'],
  [/^🎤 (?=Voice message\b)/u, 'mic'],
  [/^📍 (?=Location\b)/u, 'location'],
  [/^🎬 (?=Sticker\b)/u, 'sticker'],
  [/^📎 /u, 'paperclip'],
  [/^🧾(?: |$)/u, 'receipt'],
  [/^ℹ️(?: |$)/u, 'info'],
  [/^🚫 (?=Message deleted$)/u, 'ban'],
];

export default function PreviewText({ text, size = 14 }) {
  const value = String(text || '');
  const match = MARKERS.find(([marker]) => marker.test(value));
  if (!match) return value;
  const [marker, icon] = match;
  // One element, so flex and line-clamped parents cannot split icon from text.
  return (
    <span>
      <Icon name={icon} size={size} /> {value.replace(marker, '')}
    </span>
  );
}
