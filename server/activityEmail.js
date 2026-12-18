// Quotation / order email policy and template.
//
// Pure functions (no Firebase, no network) so the decision rules are testable:
//   • in-app notifications stay primary — this only helps someone away from the app;
//   • Settings → Notifications controls it (Quotations / Orders);
//   • one email per document + event + recipient per window, so a status flipped
//     twice in a row cannot mail twice;
//   • unknown kinds/events send nothing, so a crafted request cannot invent a
//     new notification type.

import { escapeHtml } from './verificationTemplate.js';

export const ACTIVITY_EMAIL_WINDOW_MS = 30 * 60 * 1000;

export const ACTIVITY_KINDS = ['quotation', 'order'];

export const ACTIVITY_EVENTS = {
  quotation: ['sent', 'accepted', 'rejected'],
  order: ['placed', 'status', 'payment'],
};

export function preferenceKeyFor(kind) {
  return kind === 'order' ? 'orders' : 'quotations';
}

export function shouldSendActivityEmail({
  kind,
  event,
  preferences = {},
  lastSentAt = 0,
  now = Date.now(),
}) {
  if (!ACTIVITY_KINDS.includes(kind)) return { send: false, reason: 'unsupported-kind' };
  const events = ACTIVITY_EVENTS[kind] || [];
  if (!events.includes(event)) return { send: false, reason: 'unsupported-event' };
  if (preferences?.[preferenceKeyFor(kind)] === false) return { send: false, reason: 'preference-off' };
  const previous = Number(lastSentAt) || 0;
  if (previous && now - previous < ACTIVITY_EMAIL_WINDOW_MS) {
    return { send: false, reason: 'throttled' };
  }
  return { send: true, reason: 'ok' };
}

const COPY = {
  quotation: {
    sent: { title: 'New quotation', line: 'sent you a quotation to review.' },
    accepted: { title: 'Quotation accepted', line: 'accepted your quotation.' },
    rejected: { title: 'Quotation declined', line: 'declined your quotation.' },
  },
  order: {
    placed: { title: 'New order', line: 'placed an order with you.' },
    status: { title: 'Order update', line: 'updated an order.' },
    payment: { title: 'Payment update', line: 'updated a payment.' },
  },
};

export function activityCopy(kind, event) {
  return COPY[kind]?.[event] || null;
}

/**
 * @param {object} input
 * @param {'quotation'|'order'} input.kind
 * @param {string} input.event
 * @param {string} [input.recipientName]
 * @param {string} [input.actorName]
 * @param {string} [input.title]        e.g. "Quotation Q-1042" / "Order SW-9"
 * @param {string} [input.statusLabel]  current status / payment status
 * @param {string} [input.total]        already formatted total
 * @param {string} [input.note]
 * @param {string} [input.url]          link to the document (authorised page)
 */
export function buildActivityEmail({
  kind,
  event,
  recipientName = '',
  actorName = 'Someone',
  title = '',
  statusLabel = '',
  total = '',
  note = '',
  url = '',
}) {
  const copy = activityCopy(kind, event);
  if (!copy) throw new Error(`Unsupported activity email: ${kind}/${event}`);

  const safeActor = escapeHtml(actorName || 'Someone');
  const safeRecipient = escapeHtml(recipientName || 'there');
  const safeTitle = escapeHtml(title || '');
  const safeStatus = escapeHtml(statusLabel || '');
  const safeTotal = escapeHtml(total || '');
  const safeNote = escapeHtml(String(note || '').slice(0, 400));
  const safeUrl = escapeHtml(url || 'https://seedwelhub.vercel.app');

  const subject = `${copy.title} — Seedwel Hub${safeTitle ? ` (${safeTitle})` : ''}`;

  const rows = [
    safeStatus ? `<tr><td style="padding:4px 0;color:#5b6b82;font-size:13px;">Status</td><td style="padding:4px 0;color:#101f36;font-size:13px;font-weight:600;">${safeStatus}</td></tr>` : '',
    safeTotal ? `<tr><td style="padding:4px 0;color:#5b6b82;font-size:13px;">Total</td><td style="padding:4px 0;color:#101f36;font-size:13px;font-weight:600;">${safeTotal}</td></tr>` : '',
  ].join('');

  const htmlContent = `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f6f8fb;font-family:Arial,Helvetica,sans-serif;color:#101f36;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:14px;border:1px solid #e5eaf2;">
      <tr>
        <td style="padding:20px 24px 8px 24px;">
          <span style="display:inline-block;font-size:18px;font-weight:700;color:#101f36;">Seedwel Hub</span>
        </td>
      </tr>
      <tr>
        <td style="padding:0 24px;">
          <h1 style="margin:8px 0 4px 0;font-size:20px;color:#101f36;">${copy.title}</h1>
          <p style="margin:0 0 12px 0;font-size:14px;line-height:1.5;color:#3b4a61;">
            Hi ${safeRecipient}, <strong>${safeActor}</strong> ${escapeHtml(copy.line)}
          </p>
          ${safeTitle ? `<p style="margin:0 0 8px 0;font-size:15px;font-weight:700;color:#101f36;">${safeTitle}</p>` : ''}
          ${rows ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 12px 0;">${rows}</table>` : ''}
          ${safeNote ? `<p style="margin:0 0 12px 0;font-size:13px;line-height:1.5;color:#3b4a61;">“${safeNote}”</p>` : ''}
          <p style="margin:18px 0 24px 0;">
            <a href="${safeUrl}" style="display:inline-block;background:#22a53d;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:11px 18px;border-radius:8px;">Open in Seedwel Hub</a>
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:0 24px 20px 24px;">
          <p style="margin:0;font-size:12px;line-height:1.5;color:#7b8a9e;">
            You receive this because Quotations or Orders notifications are on in
            Settings → Notifications. In-app notifications always show the full history.
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textContent = [
    `${copy.title} — Seedwel Hub`,
    '',
    `Hi ${recipientName || 'there'}, ${actorName || 'Someone'} ${copy.line}`,
    title ? `\n${title}` : '',
    statusLabel ? `Status: ${statusLabel}` : '',
    total ? `Total: ${total}` : '',
    note ? `\n"${String(note).slice(0, 400)}"` : '',
    '',
    `Open: ${url || 'https://seedwelhub.vercel.app'}`,
  ]
    .filter(Boolean)
    .join('\n');

  return { subject, htmlContent, textContent };
}

/** "payment_submitted" -> "Payment submitted"; used in the email rows. */
export function humanStatus(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  const spaced = text.replace(/[_-]+/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** URL of the authorised page for a reference, using the public app origin. */
export function activityUrl(kind, id, origin = 'https://seedwelhub.vercel.app') {
  if (!id) return origin;
  return kind === 'order' ? `${origin}/order/${id}` : `${origin}/quotation/${id}`;
}
