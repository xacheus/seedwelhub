import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import Spinner from '../components/Spinner';
import Avatar from '../components/Avatar';
import Icon from '../components/Icon';
import { EmptyState, ErrorState } from '../components/PageState';
import useAsync from '../hooks/useAsync';
import {
  archiveConversation,
  deleteConversationForUser,
  getConversationsForUser,
} from '../services/messageService';
import { relativeTime, timestampMillis } from '../utils/format';
import {
  conversationArchived,
  conversationUnreadCount,
  conversationContext,
  filterConversations,
  isPresenceRecent,
} from '../utils/chat';
import PreviewText from '../components/chat/PreviewText';

// ---------------------------------------------------------------------------
// The Messages inbox.
//
// Rows carry the details the upgraded chat produces: exact unread counts,
// online presence from heartbeats, muted/blocked markers and the listing a
// product enquiry belongs to. Search covers the participant, the last message
// and the listing; archived threads live on their own tab; deleting a thread
// removes it from this user's inbox only (the other side keeps it, and a new
// message brings it back).
// ---------------------------------------------------------------------------

const TABS = [
  { id: 'active', label: 'Inbox' },
  { id: 'archived', label: 'Archived' },
];

export default function MessagesPage() {
  const { user } = useAuth();
  const { showToast } = useToast();
  const { data, loading, error, retry } = useAsync(
    () => (user ? getConversationsForUser(user.uid) : Promise.resolve([])),
    [user]
  );

  const [query, setQuery] = useState('');
  const [tab, setTab] = useState('active');
  const [busyId, setBusyId] = useState('');
  const [confirmId, setConfirmId] = useState('');
  const [removedIds, setRemovedIds] = useState([]);

  const conversations = data || [];

  const rows = useMemo(() => {
    const filtered = filterConversations(conversations, {
      uid: user?.uid,
      query,
      archived: tab === 'archived',
    });
    return filtered.filter((conv) => !removedIds.includes(conv.id));
  }, [conversations, query, removedIds, tab, user?.uid]);

  const archivedCount = useMemo(
    () => filterConversations(conversations, { uid: user?.uid, archived: true }).length,
    [conversations, user?.uid]
  );

  const otherIdOf = (conv) => (conv.participantIds || []).find((p) => p !== user.uid);

  const otherName = (conv) => {
    const otherId = otherIdOf(conv);
    return otherId ? conv[`displayName_${otherId}`] || 'User' : 'Conversation';
  };

  const otherPhoto = (conv) => {
    const otherId = otherIdOf(conv);
    return (otherId && conv[`photoURL_${otherId}`]) || conv.otherPhoto || '';
  };

  const previewFor = (conv) => {
    const clearedAt = timestampMillis(conv.lastClearedAt?.[user.uid]);
    const lastAt = timestampMillis(conv.lastMessageAt);
    return clearedAt >= lastAt ? '' : (conv.lastMessage || '');
  };

  const isOnline = (conv) => {
    const otherId = otherIdOf(conv);
    return Boolean(otherId && isPresenceRecent(conv.presence?.[otherId]));
  };

  const handleArchive = async (conv, archived) => {
    setBusyId(conv.id);
    try {
      await archiveConversation(conv.id, user.uid, archived);
      showToast(archived ? 'Conversation archived.' : 'Conversation moved to your inbox.', 'success');
      retry();
    } catch (err) {
      showToast(err.message || 'Could not update this conversation.', 'error');
    } finally {
      setBusyId('');
    }
  };

  const handleDelete = async (conv) => {
    setBusyId(conv.id);
    try {
      await deleteConversationForUser(conv.id, user.uid);
      // Hide immediately; the other participant keeps their copy and the thread
      // returns automatically on the next incoming message.
      setRemovedIds((ids) => [...ids, conv.id]);
      setConfirmId('');
      showToast('Conversation removed from your view.', 'success');
    } catch (err) {
      showToast(err.message || 'Could not remove this conversation.', 'error');
    } finally {
      setBusyId('');
    }
  };

  return (
    <div className="container page">
      <div className="page__header">
        <h1 className="page__title">Messages</h1>
        <p className="page__subtitle">Your conversations on Seedwel Hub.</p>
      </div>

      {loading && <Spinner size="large" />}
      {!loading && error && <ErrorState message={error} onRetry={retry} />}

      {!loading && !error && conversations.length > 0 && (
        <>
          <div className="chat-inbox__toolbar">
            <div className="chat-inbox__tabs" role="tablist" aria-label="Conversation views">
              {TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={tab === item.id}
                  className={`chat-inbox__tab${tab === item.id ? ' chat-inbox__tab--active' : ''}`}
                  onClick={() => setTab(item.id)}
                >
                  {item.label}
                  {item.id === 'archived' && archivedCount > 0 && (
                    <span className="chat-inbox__tab-count">{archivedCount}</span>
                  )}
                </button>
              ))}
            </div>
            <label className="chat-inbox__search">
              <span className="sr-only">Search conversations</span>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search by name, message or listing"
                className="form__input"
              />
            </label>
          </div>
        </>
      )}

      {!loading && !error && conversations.length === 0 && (
        <EmptyState
          title="No messages yet"
          message="Start a conversation from a product, service or business page."
          action={<Link to="/marketplace" className="btn btn--primary">Browse Marketplace</Link>}
        />
      )}

      {!loading && !error && conversations.length > 0 && rows.length === 0 && (
        <EmptyState
          title={query ? 'No matching conversations' : tab === 'archived' ? 'Nothing archived' : 'Inbox is empty'}
          message={
            query
              ? 'Try a different name, message or listing.'
              : tab === 'archived'
                ? 'Archived conversations are kept here with all their history.'
                : 'Everything here has been removed from your view.'
          }
          action={
            query ? (
              <button type="button" className="btn btn--secondary" onClick={() => setQuery('')}>
                Clear search
              </button>
            ) : null
          }
        />
      )}

      {!loading && !error && rows.length > 0 && (
        <div className="panel">
          <ul>
            {rows.map((conv) => {
              const unread = conversationUnreadCount(conv, user.uid);
              const online = isOnline(conv);
              const muted = Boolean(conv.muted?.[user.uid]);
              const blocked = Boolean(
                conv.blockedBy?.[user.uid] ||
                  (otherIdOf(conv) && conv.blockedBy?.[otherIdOf(conv)])
              );
              const archived = conversationArchived(conv, user.uid);
              const listing = conversationContext(conv);
              const busy = busyId === conv.id;

              return (
                <li key={conv.id} className="chat-inbox__row">
                  <Link
                    to={`/messages/${conv.id}`}
                    className={`chat-list__item${unread ? ' chat-list__item--unread' : ''}`}
                  >
                    <span className="chat-list__avatar-wrap">
                      <Avatar src={otherPhoto(conv)} name={otherName(conv)} size="md" />
                      {online && <i className="chat-list__online" title="Online" />}
                    </span>
                    <div className="chat-list__item-body">
                      <div className="chat-list__item-top">
                        <span className="chat-list__item-name">{otherName(conv)}</span>
                        {muted && (
                          <span className="chat-list__flag" title="Muted" aria-label="Muted">
                            <Icon name="bellOff" size={13} />
                          </span>
                        )}
                        {blocked && (
                          <span className="chat-list__flag" title="Blocked" aria-label="Blocked">
                            <Icon name="ban" size={13} />
                          </span>
                        )}
                        {archived && (
                          <span className="chat-list__flag" title="Archived" aria-label="Archived">
                            <Icon name="archive" size={13} />
                          </span>
                        )}
                        {conv.lastMessageAt && (
                          <span className="chat-list__item-time">{relativeTime(conv.lastMessageAt)}</span>
                        )}
                      </div>
                      <div className="chat-list__item-preview">
                        <PreviewText text={previewFor(conv) || 'No messages yet'} />
                      </div>
                      {listing?.name && (
                        <div className="chat-list__item-context">
                          {listing.type === 'service' ? 'Service' : 'Listing'}: {listing.name}
                        </div>
                      )}
                    </div>
                    {unread > 0 && (
                      <span className="chat-list__unread chat-list__unread--count" aria-label={`${unread} unread`}>
                        {unread > 99 ? '99+' : unread}
                      </span>
                    )}
                  </Link>

                  {confirmId === conv.id ? (
                    <div className="chat-inbox__confirm" role="group" aria-label="Confirm removal">
                      <span>Remove from your view?</span>
                      <button
                        type="button"
                        className="btn btn--sm btn--danger"
                        disabled={busy}
                        onClick={() => handleDelete(conv)}
                      >
                        {busy ? 'Removing…' : 'Remove'}
                      </button>
                      <button
                        type="button"
                        className="btn btn--sm btn--secondary"
                        onClick={() => setConfirmId('')}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="chat-inbox__actions">
                      <button
                        type="button"
                        className="chat-inbox__action"
                        disabled={busy}
                        aria-label={archived ? `Unarchive ${otherName(conv)}` : `Archive ${otherName(conv)}`}
                        title={archived ? 'Move back to inbox' : 'Archive'}
                        onClick={() => handleArchive(conv, !archived)}
                      >
                        <Icon name={archived ? 'arrowLeft' : 'archive'} size={17} />
                      </button>
                      <button
                        type="button"
                        className="chat-inbox__action"
                        disabled={busy}
                        aria-label={`Remove ${otherName(conv)} from your view`}
                        title="Remove from your view"
                        onClick={() => setConfirmId(conv.id)}
                      >
                        <Icon name="trash" size={17} />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
