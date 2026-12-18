# Marketplace messaging

Seedwel Hub's messaging is a Firebase-backed direct + group chat that already
shipped (real-time polling, typing, receipts, media, groups, admin). This
document records the **marketplace upgrade**: what changed, how it is verified,
and what is deliberately still open.

## What the upgrade added

### 1. Product-scoped conversations (no mixed enquiries)

`findOrCreateConversation()` now derives the document id from *pair + listing*:

```
buyer_1_seller_1                     ← plain marketplace thread
buyer_1_seller_1_prod_coffee         ← enquiry about one listing
buyer_1_seller_1_prod_arabica        ← a different listing, separate thread
```

- The same buyer/seller/listing always resolves to the same document, so the
  "Message seller" button can never create duplicates.
- Different listings no longer collapse into one unrelated thread.
- Conversations stored before scoping (pair id + `sharedProductId`) are reused
  when the listing matches, so existing history is never orphaned.
- Each thread stores `context: { type, id, name, price, currency, image }`; the
  thread's info panel renders it as a card with the image, name and price and a
  link back to the listing.

### 2. Inbox: unread counts, search, archive, delete-for-me

| Feature | Where |
| --- | --- |
| Exact unread counts (`unreadCounts.<uid>`) | incremented on every send, reset when the thread is opened |
| Search by person / last message / listing | `filterConversations()` in `src/utils/chat.js` |
| Archive + Archived tab (per user) | `archiveConversation()`, `archivedBy.<uid>` |
| Delete from my view only | `deleteConversationForUser()`, `deletedFor.<uid>` |
| Restore on new message | the sender clears the recipient's `deletedFor` key |
| Muted / blocked / archived markers, online dot | inbox row |

Rows written before `unreadCounts` existed fall back to the old timestamp rule
(0 or 1) instead of showing a misleading zero.

### 3. Blocking enforced in the service, not just the UI

`sendMessage()` now loads (or is handed) the conversation and refuses when:

- the caller is not a participant → `conversation/forbidden`
- either side has blocked the thread → `conversation/blocked`
- the conversation was deleted/does not exist → `conversation/not-found`

The composer still disables itself for the same reasons; this closes the gap
where calling the service directly bypassed the header UI.

### 4. Attachment safety

- Images: JPEG/PNG/WebP/GIF/HEIC up to 10 MB. Video: up to 80 MB.
- Documents (new): PDF, Word, Excel, PowerPoint, CSV, TXT, RTF, OpenDocument up
  to **15 MB** — validated by `src/utils/attachments.js`.
- Executable/active content (`exe`, `msi`, `sh`, `js`, `html`, `svg`, `apk`,
  `vbs`, …) is rejected **before** upload, and documents upload with Cloudinary's
  `raw` resource type, which serves them as downloads rather than page code.

### 5. Brevo message emails (fallback, not the primary channel)

In-app notifications and push remain primary. `POST /api/notify-message`
(optional, server-only secrets) emails a recipient who is not in the app:

- the client pings it after a direct send (fire-and-forget, lazily imported);
- the endpoint re-reads the conversation, the recipient and their
  `notificationPrefs` server-side — the client is never trusted;
- `shouldSendMessageEmail()` (pure, tested) suppresses the email when the
  recipient read the thread in the last 2 minutes, muted or blocked the thread,
  or switched Messages off in Settings → Notifications;
- one email per conversation/recipient per 10 minutes, carrying a message count,
  so a burst becomes a single "3 new messages from …" mail;
- without the Brevo/Admin secrets the endpoint answers `501` and the client
  stays silent (no email, everything else works).

See `brevo-email.md` for the credentials and the Brevo domain setup.

### 6. Security rules

`conversations` gains three allowed fields with per-field constraints:

- `archivedBy` / `deletedFor` — my own key only. A non-self `deletedFor` change
  must be a *removal* (the sender un-hiding the thread), never a hide.
- `unreadCounts` — any participant key may change (the sender increments the
  recipient's), values must be integers 0–9999 and keys must be participants.
  Nobody can invent a third account.

Message reads/writes already require conversation or group participation; that
is unchanged.

## Verification

`npm run verify` runs two new suites:

- **`scripts/verify-messaging-upgrade.mjs`** (21 checks) — real service layer
  against the in-memory Firestore: product scoping, legacy reuse, duplicate
  prevention, unread increment/reset, archive, delete-for-me + restore, block and
  participant authorisation, inbox search, context shapes, attachment rules.
- **`scripts/verify-message-email.mjs`** (16 checks) — email policy (active,
  muted, blocked, preference-off, throttled), batched subject, escaping, no
  tracking pixel, and static checks that no Brevo/Admin secret can reach `src/`.

The pre-existing `verify-messaging.mjs`, `verify-chat-workspace.mjs`,
`verify-groups.mjs` and `verify-support.mjs` suites still pass.

## Android / Capacitor — NOT verified here

A working website does not prove the Android app works, and no device or emulator
was available on this machine. Before release, on a real device with two
accounts, check:

1. Sign-in, then open a product → **Message seller** (thread opens on the product
   card).
2. Send text both directions; confirm delivery ticks, read receipts, typing and
   unread counts in the inbox.
3. Attach an image from the camera and from the gallery; attach a PDF.
4. Notification arrives in the background; tapping it opens the right thread.
5. Keyboard open/close keeps the composer visible; back navigation returns to
   the inbox; no overlapping elements on a small screen.
6. Airplane mode: sending fails gracefully, and the thread recovers on
   reconnection without duplicates.
7. `npm run android:debug` for the build; Codemagic for signed artefacts.

## Still open (not implemented, not simulated)

- **Quotations and orders inside a conversation.** The card design needs a
  product decision about who may attach which document and which entry point to
  use (quotation page, order page, or a picker in the chat menu). Nothing was
  faked: no placeholder messages, no seeded conversations.
- **Quotation / order-update emails.** `api/notify-message.js` only handles chat
  messages; the same Brevo transport can carry those events once their triggers
  exist.
- **Delivery webhooks.** The endpoint reports "Brevo accepted", not "delivered";
  webhook verification and delivery records are a separate stage.
