// Message-notification email policy and template.
//
// Pure functions only (no Firebase, no network) so the rules that decide *when*
// a message is worth an email are unit-tested:
//
//   • in-app notifications stay the primary channel — this is the fallback for
//     someone who is not looking at the app;
//   • a recipient who read the thread seconds ago gets nothing;
//   • muted and blocked conversations never email;
//   • the per-category preference (Settings → Notifications → Messages) wins;
//   • one email per conversation/recipient per window, with a message count, so
//     a burst becomes a single "3 new messages" mail instead of three.

import { escapeHtml } from './verificationTemplate.js';

export const EMAIL_BATCH_WINDOW_MS = 10 * 60 * 1000;
export const ACTIVE_GRACE_MS = 2 * 60 * 1000;
const SITE_URL = 'https://seedwelhub.vercel.app';
const GREEN = '#22a53d';
const NAVY = '#101f36';
const PAGE_BG = '#f6f8fb';

function millis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') return value.toMillis();
  if (typeof value.toDate === 'function') return value.toDate().getTime();
  if (typeof value === 'number') return value;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * @param {object} input
 * @param {object} input.conversation      Conversation document.
 * @param {string} input.recipientId       Who would receive the email.
 * @param {object} [input.preferences]     recipient's `notificationPrefs`.
 * @param {number} [input.lastSentAt]      ms timestamp of the previous email.
 * @param {number} [input.now]
 * @returns {{ send: boolean, reason: string }}
 */
export function shouldSendMessageEmail({
  conversation,
  recipientId,
  preferences = {},
  lastSentAt = 0,
  now = Date.now(),
}) {
  if (!conversation || !recipientId) return { send: false, reason: 'invalid' };

  const participants = conversation.participantIds || conversation.participants || [];
  if (!participants.includes(recipientId)) return { send: false, reason: 'not-participant' };
  if (conversation.blockedBy?.[recipientId]) return { send: false, reason: 'blocked' };
  if (conversation.muted?.[recipientId]) return { send: false, reason: 'muted' };

  // Settings → Notifications: any category left on defaults to on.
  if (preferences?.messages === false) return { send: false, reason: 'preference-off' };

  const readAt = millis(conversation.lastReadBy?.[recipientId]);
  if (readAt && now - readAt < ACTIVE_GRACE_MS) return { send: false, reason: 'active' };

  const previous = millis(lastSentAt);
  if (previous && now - previous < EMAIL_BATCH_WINDOW_MS) {
    return { send: false, reason: 'throttled' };
  }

  return { send: true, reason: 'ok' };
}

/**
 * Builds the notification email. `count` > 1 becomes a batched summary.
 */
export function buildMessageEmail({
  recipientName = '',
  senderName = 'Someone',
  preview = '',
  count = 1,
  conversationId = '',
  productName = '',
}) {
  const messages = Math.max(1, Number(count) || 1);
  const subject =
    messages > 1
      ? `${messages} new messages from ${senderName} on Seedwel Hub`
      : `New message from ${senderName} on Seedwel Hub`;

  const url = conversationId
    ? `${SITE_URL}/messages/${encodeURIComponent(conversationId)}`
    : `${SITE_URL}/messages`;
  const greeting = String(recipientName || '').trim().split(/\s+/)[0] || 'there';

  const contextLine = productName
    ? `About: ${productName}`
    : 'You have a new message on Seedwel Hub.';

  const htmlContent = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1" /><title>${escapeHtml(subject)}</title></head>
  <body style="margin:0;padding:0;background:${PAGE_BG};">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE_BG};padding:24px 12px;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;padding:32px;font-family:Arial,Helvetica,sans-serif;">
          <tr><td style="font-size:16px;font-weight:bold;color:${NAVY};padding-bottom:6px;">Seedwel Hub</td>
              <td align="right" style="font-size:12px;color:#5b6b82;">Buy. Sell. Manage. Grow.</td></tr>
          <tr><td colspan="2" style="padding-top:18px;font-size:16px;line-height:1.6;color:${NAVY};">
            <p style="margin:0 0 12px;">Hi ${escapeHtml(greeting)},</p>
            <p style="margin:0 0 12px;">${escapeHtml(contextLine)}</p>
            <p style="margin:0 0 18px;padding:12px 14px;background:${PAGE_BG};border-left:3px solid ${GREEN};border-radius:6px;font-size:14px;color:#334155;">
              ${escapeHtml(preview || 'Open the conversation to read the message.')}
            </p>
            <p style="margin:0 0 22px;text-align:center;">
              <a href="${escapeHtml(url)}" style="display:inline-block;background:${GREEN};color:#ffffff;text-decoration:none;font-weight:bold;font-size:15px;padding:12px 24px;border-radius:8px;">
                Open conversation
              </a>
            </p>
            <p style="margin:0;font-size:12px;line-height:1.6;color:#5b6b82;">
              You are receiving this because someone messaged you on Seedwel Hub.
              Change this in Settings → Notifications, or mute the conversation in the app.
            </p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;

  const textContent = [
    `Hi ${greeting},`,
    '',
    contextLine,
    '',
    preview || 'Open the conversation to read the message.',
    '',
    `Open: ${url}`,
    '',
    'Change this in Settings → Notifications, or mute the conversation in the app.',
    'Seedwel Hub · Buy. Sell. Manage. Grow.',
  ].join('\n');

  return { subject, htmlContent, textContent };
}
