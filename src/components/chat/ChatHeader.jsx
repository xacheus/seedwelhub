import { useRef, useState } from 'react';
import Avatar from '../Avatar';
import Icon from '../Icon';
import ChatMenu, { ChatMenuDivider, ChatMenuItem, ChatMenuTitle } from './ChatMenu';
import { messagePreview } from '../../utils/chat';
import PreviewText from './PreviewText';

// ---------------------------------------------------------------------------
// The fixed chat header:
//
//   ← | avatar | Name + status | 🔔 | ⋮
//
// It stays visible while messages scroll underneath it in the message list.
// The ← button returns to the conversation list (the marketplace navigation
// itself lives in the site header and is hidden while a chat owns the screen),
// the avatar/name opens the conversation/group info panel, the bell toggles
// notifications for this thread, and ⋮ opens the menu supplied by the
// workspace (search, media, safety items, quick thread switching, …).
//
// Voice / video call buttons are deliberately absent: calling is not
// implemented in this release, and a control that only shows a toast would be
// a lie about the product's capabilities.
// ---------------------------------------------------------------------------

export default function ChatHeader({
  title,
  subtitle,
  typingLabel = '',
  avatarSrc,
  muted = false,
  pinnedMessage = null,
  menuItems = [],
  backLabel = 'Back to conversations',
  drawerLabel = 'All conversations',
  onBack,
  onOpenMenuDrawer,
  onOpenInfo,
  onToggleMute,
  onUnpin,
  onJumpToMessage,
}) {
  const moreRef = useRef(null);
  const [moreOpen, setMoreOpen] = useState(false);

  const online = !typingLabel && subtitle === 'Online';

  return (
    <header className="chat-header">
      <button
        type="button"
        className="chat-header__icon chat-header__icon--back"
        onClick={onBack}
        aria-label={backLabel}
        title={backLabel}
      >
        <Icon name="arrowLeft" size={22} />
      </button>

      <button type="button" className="chat-header__identity" onClick={onOpenInfo} title="View details">
        <Avatar src={avatarSrc} name={title} size="sm" />
        <span className="chat-header__titles">
          <span className="chat-header__title">{title}</span>
          <span
            className={[
              'chat-header__status',
              typingLabel ? 'chat-header__status--typing' : '',
              online ? 'chat-header__status--online' : '',
            ]
              .filter(Boolean)
              .join(' ')}
          >
            {typingLabel ? `${typingLabel}…` : subtitle}
          </span>
        </span>
      </button>

      <div className="chat-header__actions">
        <button
          type="button"
          className={`chat-header__icon${muted ? ' chat-header__icon--active' : ''}`}
          onClick={onToggleMute}
          aria-pressed={muted}
          aria-label={muted ? 'Unmute notifications' : 'Mute notifications'}
          title={muted ? 'Unmute notifications' : 'Mute notifications'}
        >
          <Icon name={muted ? 'bellOff' : 'bell'} size={20} />
        </button>
        <button
          ref={moreRef}
          type="button"
          className="chat-header__icon"
          onClick={() => setMoreOpen((v) => !v)}
          aria-label="More options"
          aria-expanded={moreOpen}
          title="More options"
        >
          <Icon name="moreVertical" size={20} strokeWidth={2.4} />
        </button>
      </div>

      <ChatMenu open={moreOpen} onClose={() => setMoreOpen(false)} anchorRef={moreRef} width={250}>
        <ChatMenuTitle>Message settings</ChatMenuTitle>
        {onOpenMenuDrawer && (
          <>
            <ChatMenuItem icon="chat" label={drawerLabel} onClick={() => { setMoreOpen(false); onOpenMenuDrawer(); }} />
            <ChatMenuDivider />
          </>
        )}
        {menuItems.map((item, index) =>
          item.divider ? (
            <ChatMenuDivider key={`divider-${index}`} />
          ) : (
            <ChatMenuItem
              key={item.label}
              icon={item.icon}
              label={item.label}
              hint={item.hint}
              danger={item.danger}
              disabled={item.disabled}
              onClick={() => {
                setMoreOpen(false);
                item.onClick && item.onClick();
              }}
            />
          )
        )}
      </ChatMenu>

      {pinnedMessage && !pinnedMessage.deleted && (
        <button
          type="button"
          className="chat-pinned"
          onClick={() => onJumpToMessage && onJumpToMessage(pinnedMessage.id)}
          title="Jump to pinned message"
        >
          <span className="chat-pinned__icon" aria-hidden="true"><Icon name="pin" size={14} /></span>
          <span className="chat-pinned__preview">
            <small>Pinned</small>
            <PreviewText text={messagePreview(pinnedMessage)} size={13} />
          </span>
          {onUnpin && (
            <span
              className="chat-pinned__unpin"
              role="button"
              tabIndex={-1}
              aria-label="Unpin message"
              onClick={(e) => {
                e.stopPropagation();
                onUnpin();
              }}
            >
              <Icon name="close" size={13} />
            </span>
          )}
        </button>
      )}
    </header>
  );
}
