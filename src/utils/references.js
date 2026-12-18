import { formatCurrency, formatDate } from './format';
import { QUOTATION_STATUS_LABELS } from './constants';

// Quotation / order references inside a conversation.
//
// A message carries only `reference: { kind, id }`. The card then loads the
// document with the *viewer's* credentials, so Firestore rules decide who may
// see the number, total and status — a screenshot-worthy snapshot is never
// stored in the message itself.

export const REFERENCE_KINDS = {
  QUOTATION: 'quotation',
  ORDER: 'order',
};

export function isReferenceKind(kind) {
  return kind === REFERENCE_KINDS.QUOTATION || kind === REFERENCE_KINDS.ORDER;
}

export function referenceHref(kind, id) {
  if (!id) return null;
  return kind === REFERENCE_KINDS.ORDER ? `/order/${id}` : `/quotation/${id}`;
}

// Pure summary used by the card and the picker, so both read the same fields.
export function referenceSummary(kind, doc) {
  if (!doc) return null;
  const total = doc.total != null ? formatCurrency(doc.total, doc.currency || 'UGX') : '';
  if (kind === REFERENCE_KINDS.ORDER) {
    return {
      title: `Order ${doc.orderNumber || doc.id || ''}`.trim(),
      status: String(doc.status || ''),
      payment: doc.paymentStatus ? `Payment ${doc.paymentStatus}` : '',
      total,
      meta: formatDate(doc.createdAt),
      href: referenceHref(kind, doc.id),
    };
  }
  return {
    title: `Quotation ${doc.quotationNumber || doc.id || ''}`.trim(),
    status: QUOTATION_STATUS_LABELS[doc.status] || String(doc.status || ''),
    payment: '',
    total,
    meta: doc.validUntil ? `Valid until ${formatDate(doc.validUntil)}` : formatDate(doc.createdAt),
    href: referenceHref(kind, doc.id),
  };
}
