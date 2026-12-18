import { useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { subscribeConversations } from '../services/messageService';
import { totalUnreadCount } from '../utils/chat';

// Live "unread messages" total for the navigation badge.
//
// One collection-level listener for the signed-in user — not one listener per
// conversation — and it is only created when a menu that actually shows the
// badge is mounted (`enabled`). Conversations that the user archived, deleted
// for themselves or muted are excluded by `totalUnreadCount`.
export default function useUnreadMessages(enabled = true) {
  const { user } = useAuth();
  const [count, setCount] = useState(0);

  useEffect(() => {
    const uid = user?.uid;
    if (!enabled || !uid) {
      setCount(0);
      return undefined;
    }
    let alive = true;
    const unsubscribe = subscribeConversations(
      uid,
      (list) => {
        if (alive) setCount(totalUnreadCount(list, uid));
      },
      () => {
        // A badge is cosmetic: never surface an error for it.
      }
    );
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [enabled, user?.uid]);

  return count;
}
