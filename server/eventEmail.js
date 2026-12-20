// Transactional email dispatch for every marketplace event.
//
// Server-only. Reached exclusively through `/api/*` — this module must never be
// imported from `src/`. It owns three things:
//
//   1. `EMAIL_TEMPLATES` — the 25 transactional templates. Content is built
//      here on the server from event data; no email HTML is generated in the
//      browser, so a crafted client can never alter what is sent.
//   2. `sendEventEmail(...)` — preference-aware, idempotent delivery through
//      Brevo (`server/brevo.js`). One message per (event, recipient) — retries
//      of the same event (webhook redelivery, request retry) never double-send.
//   3. `sendOrderEmails` / `createEventDispatcher` — the hooks the API layer
//      calls after orders and notifications, exactly where `api/checkout.js`
//      and `api/notify.js` expect them.
//
// Notification preferences are stored on the user profile
// (`users/{uid}.notificationPrefs`, Settings → Notifications). A category set
// to false suppresses its emails; account/security notices are still delivered
// when the account itself is the subject, and every message is logged to
// `emailLog` for auditability either way.

import { brevoConfigFromEnv, sendTransactionalEmail } from './brevo.js';
import { getAdminDb } from './firebaseAdmin.js';

// ---------------------------------------------------------------------------
// Branded layout
// ---------------------------------------------------------------------------

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function layout({ title, intro, rows = [], note = '', ctaLabel = '', ctaUrl = '' }) {
  const rowsHtml = rows.length
    ? `<table role="presentation" width="100%" cellpadding="6" style="border-collapse:collapse;margin:16px 0;">${
        rows
          .map(
            ([label, value]) =>
              `<tr><td align="left" style="color:#6b7280;font-size:13px;padding:6px 0;border-bottom:1px solid #f1f5f9;width:40%;">${escapeHtml(
                label
              )}</td><td align="left" style="color:#0f172a;font-size:14px;padding:6px 0;border-bottom:1px solid #f1f5f9;font-weight:600;">${escapeHtml(
                value
              )}</td></tr>`
          )
          .join('')
      }</table>`
    : '';
  const ctaHtml =
    ctaLabel && ctaUrl
      ? `<p style="margin:24px 0;"><a href="${escapeHtml(ctaUrl)}" style="background:#2a60d6;color:#fff;text-decoration:none;padding:12px 24px;border-radius:8px;font-weight:600;font-size:14px;">${escapeHtml(ctaLabel)}</a></p>`
      : '';
  const noteHtml = note
    ? `<p style="color:#64748b;font-size:12px;line-height:1.6;">${escapeHtml(note)}</p>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;background:#f6f8fb;font-family:Segoe UI,Roboto,Arial,sans-serif;">
<div style="max-width:560px;margin:0 auto;background:#ffffff;padding:32px;">
  <div style="font-size:20px;font-weight:700;color:#2a60d6;margin-bottom:4px;">Seedwel Hub</div>
  <div style="font-size:11px;letter-spacing:2px;color:#94a3b8;margin-bottom:24px;">SECURE SHOPPING IN ZAMBIA</div>
  <h1 style="font-size:18px;color:#0f172a;margin:0 0 12px;">${escapeHtml(title)}</h1>
  <p style="color:#334155;font-size:14px;line-height:1.7;">${escapeHtml(intro)}</p>
  ${rowsHtml}${ctaHtml}${noteHtml}
  <hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0;" />
  <p style="color:#94a3b8;font-size:11px;line-height:1.6;">Seedwel Hub · Marketplace · Lusaka, Zambia<br/>This is a transactional message about your account or order. Manage notification preferences in Settings → Notifications.</p>
</div></body></html>`;
  const text = [
    title,
    '',
    intro,
    ...rows.map(([label, value]) => `${label}: ${value}`),
    ctaLabel && ctaUrl ? `\n${ctaLabel}: ${ctaUrl}` : '',
    note ? `\n${note}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  return { html, text };
}

const APP_URL = process.env.VERIFICATION_CONTINUE_URL
  ? String(process.env.VERIFICATION_CONTINUE_URL).replace(/\/verify-email\/?$/, '')
  : 'https://seedwelhub.vercel.app';

const link = (path) => `${APP_URL}${path}`;

// ---------------------------------------------------------------------------
// The 25 transactional templates. `pref` maps to the Settings → Notifications
// category that gates delivery.
// ---------------------------------------------------------------------------

export const EMAIL_TEMPLATES = {
  // --- Orders (1-7) ---------------------------------------------------------
  'order-placed-buyer': {
    pref: 'orders',
    subject: (c) => `Order ${c.order.orderNumber} placed — we've got it!`,
    body: (c) => ({
      title: 'Order placed ✅',
      intro: `Thanks ${c.order.buyerName || 'for your order'}! Your order was received and is awaiting payment${c.order.businessName ? ` from ${c.order.businessName}` : ''}.`,
      rows: [
        ['Order number', c.order.orderNumber],
        ['Total', c.amountText],
        ['Items', (c.order.items || []).map((i) => `${i.name} × ${i.quantity}`).join(', ')],
        ['Payment method', c.order.paymentMethod || '—'],
        ['Fulfilment', c.order.fulfillment || 'delivery'],
      ],
      ctaLabel: 'View order',
      ctaUrl: link(`/orders/${c.order.id}`),
      note: 'Pay using the instructions on the order page, then submit your payment proof so the seller can confirm it.',
    }),
  },
  'order-placed-seller': {
    pref: 'orders',
    subject: (c) => `New order ${c.order.orderNumber} on Seedwel Hub`,
    body: (c) => ({
      title: 'You have a new order 🛒',
      intro: `${c.order.buyerName || 'A buyer'} placed order ${c.order.orderNumber}. Prepare the goods — you'll get another email when the payment proof arrives.`,
      rows: [
        ['Order number', c.order.orderNumber],
        ['Total', c.amountText],
        ['Items', (c.order.items || []).map((i) => `${i.name} × ${i.quantity}`).join(', ')],
        ['Buyer phone', c.order.buyerPhone || '—'],
      ],
      ctaLabel: 'Open order',
      ctaUrl: link(`/orders/${c.order.id}`),
    }),
  },
  'order-dispatched': {
    pref: 'orders',
    subject: (c) => `Order ${c.order.orderNumber} is on its way 🚚`,
    body: (c) => ({
      title: 'Order dispatched',
      intro: 'The seller dispatched your order. Here are the delivery details:',
      rows: [
        ['Order number', c.order.orderNumber],
        ['Courier', c.order.courierName || 'Seller delivery'],
        ['Tracking number', c.order.trackingNumber || '—'],
        ['Instructions', c.order.deliveryInstructions || '—'],
      ],
      ctaLabel: 'Track order',
      ctaUrl: link(`/orders/${c.order.id}`),
    }),
  },
  'order-delivered': {
    pref: 'orders',
    subject: (c) => `Order ${c.order.orderNumber} marked delivered`,
    body: (c) => ({
      title: 'Delivery confirmed',
      intro: 'The buyer confirmed that order ' + c.order.orderNumber + ' arrived. You can mark the order complete once everything is settled.',
      rows: [['Order number', c.order.orderNumber], ['Total', c.amountText]],
      ctaLabel: 'View order',
      ctaUrl: link(`/orders/${c.order.id}`),
    }),
  },
  'order-completed': {
    pref: 'orders',
    subject: (c) => `Order ${c.order.orderNumber} is complete 🎉`,
    body: (c) => ({
      title: 'Order complete',
      intro: 'Order ' + c.order.orderNumber + ' has been marked complete by both sides. Thank you for trading on Seedwel Hub!',
      rows: [['Order number', c.order.orderNumber], ['Total', c.amountText]],
      ctaLabel: 'View order',
      ctaUrl: link(`/orders/${c.order.id}`),
    }),
  },
  'order-issue-reported': {
    pref: 'orders',
    subject: (c) => `Problem reported on order ${c.order.orderNumber}`,
    body: (c) => ({
      title: 'A buyer reported a problem ⚠️',
      intro: `A problem was reported on order ${c.order.orderNumber}: ${c.issueLabel}. Open the order to respond — problems are resolved by talking it through or with admin help, never by automatic refunds.`,
      rows: [
        ['Order number', c.order.orderNumber],
        ['Problem', c.issueLabel],
        ['Details', c.issueNote || '—'],
      ],
      ctaLabel: 'Open order',
      ctaUrl: link(`/orders/${c.order.id}`),
    }),
  },
  'order-issue-acknowledged': {
    pref: 'orders',
    subject: (c) => `We received your problem report for order ${c.order.orderNumber}`,
    body: (c) => ({
      title: 'Problem report received',
      intro: 'The seller has been notified. If you cannot resolve it together, open Buyer help on the order page to ask an administrator to step in.',
      rows: [
        ['Order number', c.order.orderNumber],
        ['Problem', c.issueLabel],
      ],
      ctaLabel: 'Open order',
      ctaUrl: link(`/orders/${c.order.id}`),
    }),
  },

  // --- Payments & payment proofs (8-12) ------------------------------------
  'payment-proof-submitted': {
    pref: 'payments',
    subject: (c) => `Payment proof received for ${c.order.orderNumber}`,
    body: (c) => ({
      title: 'Payment proof submitted',
      intro: 'Your buyer submitted a payment proof. Check your account and confirm it only after you see the money.',
      rows: [
        ['Order number', c.order.orderNumber],
        ['Amount', c.amountText],
        ['Reference', c.reference],
      ],
      ctaLabel: 'Review proof',
      ctaUrl: link(`/orders/${c.order.id}`),
      note: 'Confirming generates the buyer receipt and cannot be undone.',
    }),
  },
  'payment-proof-under-review': {
    pref: 'payments',
    subject: (c) => `Your payment proof for ${c.order.orderNumber} is under review`,
    body: (c) => ({
      title: 'Payment proof under review',
      intro: 'The seller opened your payment proof for review. You will receive another message as soon as there is a decision.',
      rows: [['Order number', c.order.orderNumber], ['Amount', c.amountText]],
      ctaLabel: 'View order',
      ctaUrl: link(`/orders/${c.order.id}`),
    }),
  },
  'payment-proof-confirmed': {
    pref: 'receipts',
    subject: (c) => `Payment confirmed for ${c.order.orderNumber} ✅`,
    body: (c) => ({
      title: 'Payment confirmed',
      intro: 'The seller confirmed your payment. Your receipt is ready and the order is moving forward.',
      rows: [
        ['Order number', c.order.orderNumber],
        ['Amount', c.amountText],
        ['Receipt', c.receiptNumber || 'Issued'],
      ],
      ctaLabel: 'View receipt',
      ctaUrl: link(`/orders/${c.order.id}`),
    }),
  },
  'payment-proof-rejected': {
    pref: 'receipts',
    subject: (c) => `Payment proof for ${c.order.orderNumber} was not accepted`,
    body: (c) => ({
      title: 'Payment proof rejected',
      intro: 'The seller could not match your payment proof to a received payment. Nothing was charged — you can resubmit with better evidence.',
      rows: [
        ['Order number', c.order.orderNumber],
        ['Reason', c.reason || 'No reason given'],
      ],
      ctaLabel: 'Resubmit proof',
      ctaUrl: link(`/orders/${c.order.id}`),
      note: 'If you believe this is wrong, use Buyer help on the order page to ask an administrator to review it.',
    }),
  },
  'payment-proof-more-info': {
    pref: 'payments',
    subject: (c) => `More information needed for your payment proof (${c.order.orderNumber})`,
    body: (c) => ({
      title: 'More information needed 📝',
      intro: 'The seller needs more evidence before deciding on your payment proof.',
      rows: [
        ['Order number', c.order.orderNumber],
        ['What is needed', c.reason || 'A clearer payment screenshot or transaction reference'],
      ],
      ctaLabel: 'Update payment proof',
      ctaUrl: link(`/orders/${c.order.id}`),
    }),
  },

  // --- Documents: receipts & invoices (13-16) -------------------------------
  'receipt-issued': {
    pref: 'receipts',
    subject: (c) => `Your receipt ${c.docNumber} from ${c.businessName}`,
    body: (c) => ({
      title: 'Receipt issued',
      intro: `Receipt ${c.docNumber} was issued for your payment. Keep it for your records.`,
      rows: [
        ['Receipt number', c.docNumber],
        ['Amount', c.amountText],
        ['Seller', c.businessName],
      ],
      ctaLabel: 'Download receipt',
      ctaUrl: link(`/orders/${c.orderId ? `/${c.orderId}` : ''}`.replace('//', '/')),
    }),
  },
  'invoice-created': {
    pref: 'invoices',
    subject: (c) => `Invoice ${c.docNumber} from ${c.businessName}`,
    body: (c) => ({
      title: 'New invoice',
      intro: `${c.businessName} sent you an invoice. You can pay in parts — each instalment is confirmed against the invoice.`,
      rows: [
        ['Invoice number', c.docNumber],
        ['Amount', c.amountText],
        ['Due date', c.dueDate || '—'],
      ],
      ctaLabel: 'View invoice',
      ctaUrl: link('/documents/invoices'),
    }),
  },
  'invoice-paid': {
    pref: 'invoices',
    subject: (c) => `Invoice ${c.docNumber} paid in full ✅`,
    body: (c) => ({
      title: 'Invoice paid',
      intro: 'Invoice ' + c.docNumber + ' has been fully paid. Thank you!',
      rows: [['Invoice number', c.docNumber], ['Amount', c.amountText]],
      ctaLabel: 'View invoice',
      ctaUrl: link('/documents/invoices'),
    }),
  },
  'invoice-overdue-reminder': {
    pref: 'invoices',
    subject: (c) => `Reminder: invoice ${c.docNumber} is due`,
    body: (c) => ({
      title: 'Invoice reminder',
      intro: 'Invoice ' + c.docNumber + ' still has an outstanding balance.',
      rows: [
        ['Invoice number', c.docNumber],
        ['Outstanding', c.amountText],
        ['Due date', c.dueDate || '—'],
      ],
      ctaLabel: 'Pay invoice',
      ctaUrl: link('/documents/invoices'),
    }),
  },

  // --- Quotations (17-21) ---------------------------------------------------
  'quotation-requested': {
    pref: 'quotations',
    subject: (c) => `New quotation request ${c.docNumber}`,
    body: (c) => ({
      title: 'Quotation requested',
      intro: `${c.customerName || 'A buyer'} requested a quotation. Review the request and send your pricing.`,
      rows: [
        ['Request number', c.docNumber],
        ['Product/service', c.itemName || '—'],
        ['Note', c.note || '—'],
      ],
      ctaLabel: 'Respond',
      ctaUrl: link('/documents/quotations'),
    }),
  },
  'quotation-received': {
    pref: 'quotations',
    subject: (c) => `Your quotation ${c.docNumber} is ready`,
    body: (c) => ({
      title: 'Quotation received',
      intro: `${c.businessName} sent you a quotation. Review the pricing and decide.`,
      rows: [
        ['Quotation number', c.docNumber],
        ['Total', c.amountText],
        ['Valid until', c.validUntil || '—'],
      ],
      ctaLabel: 'View quotation',
      ctaUrl: link('/documents/quotations'),
    }),
  },
  'quotation-accepted': {
    pref: 'quotations',
    subject: (c) => `Quotation ${c.docNumber} accepted 🎉`,
    body: (c) => ({
      title: 'Quotation accepted',
      intro: 'Your quotation was accepted. Create the order or invoice to continue the sale.',
      rows: [['Quotation number', c.docNumber], ['Total', c.amountText]],
      ctaLabel: 'Open quotation',
      ctaUrl: link('/documents/quotations'),
    }),
  },
  'quotation-declined': {
    pref: 'quotations',
    subject: (c) => `Quotation ${c.docNumber} was declined`,
    body: (c) => ({
      title: 'Quotation declined',
      intro: 'The buyer declined the quotation. You can follow up or revise the offer.',
      rows: [['Quotation number', c.docNumber]],
      ctaLabel: 'Open quotation',
      ctaUrl: link('/documents/quotations'),
    }),
  },
  'quotation-expiring': {
    pref: 'quotations',
    subject: (c) => `Quotation ${c.docNumber} expires soon`,
    body: (c) => ({
      title: 'Quotation expiring ⏳',
      intro: 'Your quotation expires soon. Review it before it lapses.',
      rows: [['Quotation number', c.docNumber], ['Valid until', c.validUntil || '—']],
      ctaLabel: 'View quotation',
      ctaUrl: link('/documents/quotations'),
    }),
  },

  // --- Messages, reviews, support, account (22-25) --------------------------
  'message-received': {
    pref: 'messages',
    subject: (c) => `New message from ${c.senderName || 'someone on Seedwel Hub'}`,
    body: (c) => ({
      title: 'New message',
      intro: `${c.senderName || 'Someone'} sent you a message on Seedwel Hub.`,
      rows: [['Preview', c.preview || 'Open the conversation to read it.']],
      ctaLabel: 'Open conversation',
      ctaUrl: link('/messages'),
    }),
  },
  'review-received': {
    pref: 'orders',
    subject: (c) => `New review on ${c.itemName}`,
    body: (c) => ({
      title: 'New review ⭐',
      intro: `A buyer left a ${c.rating}-star review on ${c.itemName}.`,
      rows: [
        ['Rating', `${c.rating}/5`],
        ['Comment', c.comment || 'No comment.'],
      ],
      ctaLabel: 'View listing',
      ctaUrl: link(c.productId ? `/products/${c.productId}` : '/business'),
    }),
  },
  'support-ticket-update': {
    pref: 'security',
    subject: (c) => `Support ticket ${c.docNumber} — ${c.statusText}`,
    body: (c) => ({
      title: 'Support ticket update',
      intro: `Your support ticket ${c.docNumber} is now ${c.statusText.toLowerCase()}.`,
      rows: [
        ['Ticket number', c.docNumber],
        ['Status', c.statusText],
        ['Latest message', c.message || '—'],
      ],
      ctaLabel: 'Open ticket',
      ctaUrl: link('/support'),
    }),
  },
  'account-security-notice': {
    pref: 'security',
    subject: (c) => 'Security notice for your Seedwel Hub account',
    body: (c) => ({
      title: 'Security notice 🔐',
      intro: c.summary,
      rows: [['When', c.when || 'Just now'], ['Account', c.accountEmail || '—']],
      ctaLabel: 'Review account activity',
      ctaUrl: link('/settings?tab=sessions'),
      note: 'If you do not recognise this activity, change your password immediately and contact support.',
    }),
  },
};

// ---------------------------------------------------------------------------
// Delivery: preference-aware + idempotent
// ---------------------------------------------------------------------------

const LOG_COLLECTION = 'emailLog';

function logDocId({ template, dedupeKey, recipient }) {
  return `${template}:${dedupeKey}:${recipient}`.replace(/[^\w:.\-@]/g, '_').slice(0, 480);
}

/**
 * Send one templated transactional email.
 *
 * - `prefs` (from `users/{uid}.notificationPrefs`) gate the template category.
 * - `dedupeKey` makes delivery idempotent: the same (template, key, recipient)
 *   is sent at most once, recorded in `emailLog` before returning.
 * - Failures never throw; the caller's business action must not depend on email.
 *
 * @returns {Promise<{ok: boolean, skipped?: string, error?: string}>}
 */
export async function sendEventEmail({
  event,
  template: templateId,
  recipientId = null,
  recipientEmail = null,
  recipientName = '',
  dedupeKey,
  ctx = {},
  db = null,
  config = null,
  fetchImpl = globalThis.fetch,
}) {
  try {
    const template = EMAIL_TEMPLATES[templateId];
    if (!template) return { ok: false, error: `unknown-template:${templateId}` };

    const adminDb = db || getAdminDb();
    const resolved = await resolveRecipient(adminDb, { recipientId, recipientEmail, recipientName });
    if (!resolved.email) return { ok: false, error: 'no-recipient-email' };

    // Respect notification preferences (unknown prefs default to ON, matching
    // the Settings page default).
    const prefs = resolved.prefs || {};
    if (prefs[template.pref] === false) return { ok: false, skipped: 'preference' };

    // Idempotency: one delivery per (template, event key, recipient).
    const key = logDocId({ template: templateId, dedupeKey, recipient: resolved.email });
    const logRef = adminDb.collection(LOG_COLLECTION).doc(key);
    const existing = await logRef.get();
    if (existing.exists) return { ok: false, skipped: 'duplicate' };

    const built = template.body(ctx);
    const subject = template.subject(ctx);
    const { html, text } = layout(built);

    const brevoConfig = config || brevoConfigFromEnv();
    await sendTransactionalEmail({
      config: brevoConfig,
      to: resolved.email,
      subject,
      htmlContent: html,
      textContent: text,
      fetchImpl,
    });

    await logRef.set({
      template: templateId,
      event: event || templateId,
      dedupeKey: String(dedupeKey || ''),
      recipient: resolved.email,
      recipientId: resolved.id || null,
      subject,
      sentAt: new Date().toISOString(),
    });
    return { ok: true };
  } catch (error) {
    // Email is best-effort — log to console for the platform logs and move on.
    console.error('[eventEmail]', templateId, error?.message || error);
    return { ok: false, error: String(error?.message || error) };
  }
}

async function resolveRecipient(db, { recipientId, recipientEmail, recipientName }) {
  let email = recipientEmail || '';
  let name = recipientName || '';
  let prefs = {};
  let id = recipientId || null;
  if (recipientId && !recipientEmail) {
    const snap = await db.collection('users').doc(recipientId).get();
    if (snap.exists) {
      const u = snap.data() || {};
      email = u.email || '';
      name = name || u.name || u.displayName || '';
      prefs = u.notificationPrefs || {};
    }
  } else if (recipientId && recipientEmail) {
    const snap = await db.collection('users').doc(recipientId).get();
    if (snap.exists) prefs = (snap.data() || {}).notificationPrefs || {};
  }
  return { id, email, name, prefs };
}

// ---------------------------------------------------------------------------
// Order lifecycle hook (called by api/checkout.js and the order endpoints)
// ---------------------------------------------------------------------------

const ISSUE_LABELS = {
  not_arrived: 'Product has not arrived',
  damaged: 'Product arrived damaged',
  wrong_item: 'Wrong or incomplete product',
  not_as_described: 'Not as described',
  other: 'Something else',
};

function orderCtx(order) {
  return {
    order,
    amountText: `${order.currency || 'ZMW'} ${Number(order.total || 0).toLocaleString('en-US', {
      minimumFractionDigits: 2,
    })}`,
    businessName: order.businessName || 'the seller',
  };
}

/**
 * Send the transactional emails for one order lifecycle event.
 * `event` ∈ order_placed | order_dispatched | order_delivered | order_completed |
 *           order_issue | proof_submitted | proof_confirmed | proof_rejected |
 *           proof_more_info
 */
export async function sendOrderEmails({ order, event, actorId = null, extra = {}, db = null, config = null, fetchImpl = globalThis.fetch }) {
  const ctx = { ...orderCtx(order), ...extra };
  const opts = { db, config, fetchImpl };
  const key = (suffix) => `${order.id}:${suffix}`;
  const sends = [];

  switch (event) {
    case 'order_placed':
      sends.push(sendEventEmail({
        event, template: 'order-placed-buyer', recipientId: order.buyerId,
        dedupeKey: key('placed'), ctx, ...opts,
      }));
      sends.push(sendEventEmail({
        event, template: 'order-placed-seller', recipientId: order.ownerId,
        dedupeKey: key('placed'), ctx, ...opts,
      }));
      break;
    case 'order_dispatched':
      sends.push(sendEventEmail({
        event, template: 'order-dispatched', recipientId: order.buyerId,
        dedupeKey: key(`dispatched:${order.dispatchedAt || ''}`), ctx, ...opts,
      }));
      break;
    case 'order_delivered':
      sends.push(sendEventEmail({
        event, template: 'order-delivered', recipientId: order.ownerId,
        dedupeKey: key('delivered'), ctx, ...opts,
      }));
      break;
    case 'order_completed':
      sends.push(sendEventEmail({
        event, template: 'order-completed', recipientId: order.buyerId,
        dedupeKey: key('completed'), ctx, ...opts,
      }));
      sends.push(sendEventEmail({
        event, template: 'order-completed', recipientId: order.ownerId,
        dedupeKey: key('completed'), ctx, ...opts,
      }));
      break;
    case 'order_issue':
      sends.push(sendEventEmail({
        event, template: 'order-issue-reported', recipientId: order.ownerId,
        dedupeKey: key(`issue:${order.issue || ''}`),
        ctx: { ...ctx, issueLabel: ISSUE_LABELS[order.issue] || order.issue || 'Problem', issueNote: order.issueNote || '' },
        ...opts,
      }));
      sends.push(sendEventEmail({
        event, template: 'order-issue-acknowledged', recipientId: order.buyerId,
        dedupeKey: key(`issue:${order.issue || ''}`),
        ctx: { ...ctx, issueLabel: ISSUE_LABELS[order.issue] || order.issue || 'Problem' },
        ...opts,
      }));
      break;
    case 'proof_submitted':
      sends.push(sendEventEmail({
        event, template: 'payment-proof-submitted', recipientId: order.ownerId,
        dedupeKey: key(`proof:${extra.reference || ''}`), ctx, ...opts,
      }));
      break;
    case 'proof_confirmed':
      sends.push(sendEventEmail({
        event, template: 'payment-proof-confirmed', recipientId: order.buyerId,
        dedupeKey: key('proof-confirmed'), ctx, ...opts,
      }));
      break;
    case 'proof_rejected':
      sends.push(sendEventEmail({
        event, template: 'payment-proof-rejected', recipientId: order.buyerId,
        dedupeKey: key('proof-rejected'), ctx, ...opts,
      }));
      break;
    case 'proof_more_info':
      sends.push(sendEventEmail({
        event, template: 'payment-proof-more-info', recipientId: order.buyerId,
        dedupeKey: key('proof-more-info'), ctx, ...opts,
      }));
      break;
    default:
      return [];
  }
  return Promise.all(sends);
}

// ---------------------------------------------------------------------------
// Notification hook (called by api/notify.js)
// ---------------------------------------------------------------------------

/**
 * Build the post-notification hook used by `api/notify.js`. Sends a push to
 * the recipient's registered devices and the matching transactional email:
 *
 * - notifications carrying `related.event` (order/proof lifecycle hints the
 *   service layer attaches) trigger the dedicated lifecycle emails via
 *   `sendOrderEmails`, loading the order for full server-side content;
 * - message notifications get the message email;
 * - everything else is push-only — order/payment emails are owned by their
 *   lifecycle events, so the generic dispatcher never duplicates them.
 */
export function createEventDispatcher(optionsOrDb = {}) {
  // Accept either the options bag or the admin DB directly (the API layer
  // passes the DB as the first positional argument).
  const options = optionsOrDb && typeof optionsOrDb.collection === 'function'
    ? { db: optionsOrDb }
    : (optionsOrDb || {});
  return async function dispatch(input) {
    const notification = input?.notification || input;
    if (!notification || !notification.recipientId) return null;
    const adminDb = options.db || getAdminDb();
    const results = { push: null, email: null };
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    try {
      const { sendPushToUser } = await import('./pushService.js');
      results.push = await sendPushToUser(adminDb, notification.recipientId, {
        title: notification.title,
        body: notification.message,
        data: { type: notification.type || 'general', ...(notification.related || {}) },
        fetchImpl,
      });
    } catch (error) {
      results.push = { ok: false, error: String(error?.message || error) };
    }
    const related = notification.related || {};
    try {
      if (related.event && related.orderId) {
        const snap = await adminDb.collection('orders').doc(related.orderId).get();
        if (snap.exists) {
          results.email = await sendOrderEmails({
            order: { id: snap.id, ...snap.data() },
            event: related.event,
            actorId: options.actorId || null,
            extra: {
              reference: related.transactionReference || '',
              receiptNumber: related.receiptNumber || '',
              reason: related.reason || '',
            },
            db: adminDb,
            config: options.config || null,
            fetchImpl,
          });
        }
      } else if (notification.type === 'messages') {
        results.email = await sendEventEmail({
          event: 'message_received',
          template: 'message-received',
          recipientId: notification.recipientId,
          dedupeKey: notification.id || notification.createdAt || String(Date.now()),
          ctx: {
            senderName: related.senderName || '',
            preview: String(notification.message || '').slice(0, 160),
          },
          db: adminDb,
          config: options.config || null,
          fetchImpl,
        });
      }
    } catch (error) {
      results.email = { ok: false, error: String(error?.message || error) };
    }
    return results;
  };
}
