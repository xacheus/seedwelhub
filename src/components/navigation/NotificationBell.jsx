import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useNavigate } from 'react-router-dom';
import { useNotifications } from '../../contexts/NotificationContext';
import { notificationIcon, notificationRoute, notificationTitle } from '../../navigation/notificationRoutes';
import { relativeTime } from '../../utils/format';
import Icon from '../Icon';
import PreviewText from '../chat/PreviewText';

// Header notification bell with a compact preview panel. Clicking an entry
// marks it read and navigates straight to the item it refers to.
export default function NotificationBell() {
  const { notifications, unreadCount, markRead, markAllRead } = useNotifications();
  const [open, setOpen] = useState(false);
  const [panelPosition, setPanelPosition] = useState(null);
  const wrapRef = useRef(null);
  const panelRef = useRef(null);
  const navigate = useNavigate();

  // The popover is portalled to <body>, avoiding the sticky header's
  // backdrop-filter containing block and any clipping/stacking from header
  // ancestors. Calculate its viewport position from the bell on wider screens;
  // on phones, centre it while keeping a 12px gutter on both sides.
  useLayoutEffect(() => {
    if (!open) {
      setPanelPosition(null);
      return undefined;
    }

    const updatePosition = () => {
      const bell = wrapRef.current?.querySelector('.header-icon-btn');
      const header = wrapRef.current?.closest('.site-header');
      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const viewportHeight = window.visualViewport?.height || window.innerHeight;
      const width = Math.max(0, Math.min(window.innerWidth <= 640 ? 400 : 360, viewportWidth - 24));
      const top = Math.max(0, (header?.getBoundingClientRect().bottom ?? 0) + 10);
      const bellRect = bell?.getBoundingClientRect();
      const left = window.innerWidth <= 640 || !bellRect
        ? (viewportWidth - width) / 2
        : Math.min(Math.max(12, bellRect.right - width), viewportWidth - width - 12);
      const maxHeight = Math.max(0, viewportHeight - top - 12);

      setPanelPosition({ top, left: Math.max(12, left), width, maxHeight });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    window.visualViewport?.addEventListener('resize', updatePosition);
    window.visualViewport?.addEventListener('scroll', updatePosition);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      window.visualViewport?.removeEventListener('resize', updatePosition);
      window.visualViewport?.removeEventListener('scroll', updatePosition);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const handleClick = (event) => {
      const insideBell = wrapRef.current?.contains(event.target);
      const insidePanel = panelRef.current?.contains(event.target);
      if (!insideBell && !insidePanel) setOpen(false);
    };
    const handleKey = (event) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, [open]);

  const recent = notifications.slice(0, 6);

  const handleOpenItem = (notification) => {
    markRead(notification.id);
    setOpen(false);
    const route = notificationRoute(notification);
    if (route) navigate(route);
  };

  return (
    <div className="notif-bell" ref={wrapRef}>
      <button
        type="button"
        className="header-icon-btn"
        onClick={() => setOpen((value) => !value)}
        aria-label={`Notifications${unreadCount ? ` (${unreadCount} unread)` : ''}`}
        aria-expanded={open}
      >
        <span aria-hidden="true"><Icon name="bell" size={22} /></span>
        {unreadCount > 0 && (
          <span className="header-icon-btn__badge">{unreadCount > 9 ? '9+' : unreadCount}</span>
        )}
      </button>

      {open && panelPosition && createPortal(
        <div
          ref={panelRef}
          className="notif-pop"
          style={{
            top: `${panelPosition.top}px`,
            left: `${panelPosition.left}px`,
            width: `${panelPosition.width}px`,
            maxHeight: `${panelPosition.maxHeight}px`,
          }}
          role="menu"
        >
          <div className="notif-pop__head">
            <span>Notifications</span>
            {unreadCount > 0 && (
              <button type="button" className="notif-pop__mark" onClick={() => markAllRead()}>
                Mark all read
              </button>
            )}
          </div>

          {recent.length === 0 ? (
            <p className="notif-pop__empty">You're all caught up.</p>
          ) : (
            <ul className="notif-pop__list">
              {recent.map((notification) => (
                <li key={notification.id}>
                  <button
                    type="button"
                    className={`notif-pop__item ${notification.read ? '' : 'is-unread'}`}
                    onClick={() => handleOpenItem(notification)}
                  >
                    <span className="notif-pop__icon" aria-hidden="true">
                      <Icon name={notificationIcon(notification)} size={18} />
                    </span>
                    <span className="notif-pop__body">
                      <span className="notif-pop__title">{notificationTitle(notification)}</span>
                      <span className="notif-pop__msg"><PreviewText text={notification.message} size={13} /></span>
                      <span className="notif-pop__time">{relativeTime(notification.createdAt)}</span>
                    </span>
                    {!notification.read && <span className="notif-dot" />}
                  </button>
                </li>
              ))}
            </ul>
          )}

          <Link to="/notifications" className="notif-pop__all" onClick={() => setOpen(false)}>
            View all notifications
          </Link>
        </div>,
        document.body,
      )}
    </div>
  );
}
