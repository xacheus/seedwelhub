import { createDoc, getById, patchDoc, queryOnce, docRef } from './_base';
import { db, where, serverTimestamp, writeBatch } from '../firebase/firestore';
import {
  COLLECTIONS,
  PROOF_STATUS,
  PAYMENT_STATUS,
  ORDER_STATUS,
  INVOICE_STATUS,
  NOTIFICATION_TYPES,
} from '../utils/constants';
import { createNotification } from './notificationService';
import { createPayment } from './paymentService';
import { getOrder } from './orderService';
import { generateReceiptForOrder } from './receiptService';
import { applyInvoicePayment, getInvoice } from './invoiceService';
import { recordAuditLog } from './adminService';
import { formatCurrency } from '../utils/format';

const COL = COLLECTIONS.PAYMENT_PROOFS;

// ---------------------------------------------------------------------------
// Proof of payment.
//
// The central anti-fraud rule of the whole system:
//   an order is NEVER marked paid because a buyer uploaded a screenshot.
//
// A proof is a *claim*. It records the amount, method, transaction reference,
// date and evidence, and then waits for a human (the seller, or an admin) to
// confirm or reject it. Only that confirmation marks the order paid — and that
// is also the single point where the receipt is generated.
// ---------------------------------------------------------------------------

export function getPaymentProof(id) {
  return getById(COL, id);
}

export function getProofsByOrder(orderId) {
  return queryOnce(COL, [where('orderId', '==', orderId)], {
    orderBy: ['createdAt', 'desc'],
    limit: 20,
  });
}

export function getProofsByBuyer(buyerId, count = 50) {
  return queryOnce(COL, [where('buyerId', '==', buyerId)], {
    orderBy: ['createdAt', 'desc'],
    limit: Math.min(200, Math.max(1, Number(count) || 50)),
  });
}

export function getProofsByBusiness(businessId, count = 50) {
  return queryOnce(COL, [where('businessId', '==', businessId)], {
    orderBy: ['createdAt', 'desc'],
    limit: Math.min(200, Math.max(1, Number(count) || 50)),
  });
}

export function getPendingProofsForBusiness(businessId) {
  return queryOnce(
    COL,
    [where('businessId', '==', businessId), where('status', '==', PROOF_STATUS.SUBMITTED)],
    { orderBy: ['createdAt', 'desc'], limit: 50 }
  );
}

export async function getAllPendingProofs() {
  const statuses = [PROOF_STATUS.SUBMITTED, PROOF_STATUS.UNDER_REVIEW, PROOF_STATUS.MORE_INFO];
  const groups = await Promise.all(statuses.map((status) =>
    queryOnce(COL, [where('status', '==', status)], { orderBy: ['createdAt', 'desc'], limit: 50 })
  ));
  return groups.flat().sort((a, b) => {
    const millis = (value) => value?.toMillis?.() ??
      (typeof value?.seconds === 'number' ? value.seconds * 1000 : Number(value) || 0);
    return millis(b.submittedAt || b.createdAt) - millis(a.submittedAt || a.createdAt);
  });
}

/**
 * Buyer submits evidence of a payment they have made.
 * This creates a pending payment record and a proof awaiting review — it does
 * not change the order's payment status.
 */
export async function submitPaymentProof({
  order,
  invoice = null,
  buyerId,
  buyerName = '',
  amount,
  method,
  transactionReference,
  paymentDate,
  proofUrl = '',
  note = '',
}) {
  const businessId = order?.businessId || invoice?.businessId || null;
  const ownerId = order?.ownerId || invoice?.ownerId || null;
  const currency = order?.currency || invoice?.currency;
  const numericAmount = Number(amount) || 0;

  // A pending payment row mirrors the proof so the payments ledger stays the
  // single source of truth for money movement.
  const payment = await createPayment({
    orderId: order?.id || null,
    orderNumber: order?.orderNumber || null,
    invoiceId: invoice?.id || null,
    invoiceNumber: invoice?.invoiceNumber || null,
    businessId,
    ownerId,
    buyerId,
    buyerName,
    amount: numericAmount,
    currency,
    method,
    reference: transactionReference,
    transactionReference,
    proofUrl,
    note,
    paidAt: paymentDate || null,
  }).catch(() => null);

  const proof = await createDoc(COL, {
    orderId: order?.id || null,
    orderNumber: order?.orderNumber || null,
    invoiceId: invoice?.id || null,
    invoiceNumber: invoice?.invoiceNumber || null,
    paymentId: payment?.id || null,
    businessId,
    ownerId,
    buyerId,
    buyerName,
    amount: numericAmount,
    currency,
    method,
    transactionReference,
    paymentDate: paymentDate || null,
    proofUrl,
    note,
    status: PROOF_STATUS.SUBMITTED,
    submittedAt: serverTimestamp(),
  });

  // Move the order into "Payment Submitted" so both sides can see something
  // is in flight — but the *payment status* stays pending until reviewed.
  if (order?.id) {
    // Record the proof pointer and submitted status together. Firestore rules
    // validate this buyer update against the newly created proof, and payment
    // status remains pending until an authorized reviewer acts.
    await patchDoc(COLLECTIONS.ORDERS, order.id, {
      status: ORDER_STATUS.PAYMENT_SUBMITTED,
      latestProofId: proof.id,
      paymentStatus: PAYMENT_STATUS.PENDING,
    });
  }

  const related = {
    paymentProofId: proof.id,
    orderId: order?.id || null,
    orderNumber: order?.orderNumber || null,
    invoiceId: invoice?.id || null,
    paymentId: payment?.id || null,
    businessId,
  };
  // Lifecycle hint — the server dispatcher uses it to send the matching
  // transactional email (payment-proof-submitted) to the seller only.
  const sellerRelated = {
    ...related,
    event: 'proof_submitted',
    transactionReference: proof.transactionReference || '',
  };

  if (ownerId && ownerId !== buyerId) {
    await createNotification({
      recipientId: ownerId,
      title: 'Payment proof submitted 🧾',
      message: `${buyerName || 'A buyer'} submitted proof of ${formatCurrency(numericAmount, currency)} for order ${order?.orderNumber || invoice?.invoiceNumber || ''}. Review and confirm or reject it.`,
      type: NOTIFICATION_TYPES.PAYMENTS,
      related: sellerRelated,
    }).catch(() => {});
  }

  await createNotification({
    recipientId: buyerId,
    title: 'Payment proof received ⏳',
    message: `Your payment proof for ${order?.orderNumber || invoice?.invoiceNumber || 'your order'} is awaiting confirmation by the seller.`,
    type: NOTIFICATION_TYPES.PAYMENTS,
    related,
  }).catch(() => {});

  return proof;
}

/**
 * Seller/admin confirms a payment proof.
 *
 * This is the ONLY path that marks an order paid, and it performs the full
 * chain in order:
 *   proof confirmed → payment confirmed → invoice updated → order marked paid
 *   → receipt generated → buyer + seller notified
 */
async function commitProofReview(proof, status, { reviewerId, note = '' } = {}) {
  if (!proof?.id) throw new Error('Payment proof is missing an identifier.');

  const order = proof.orderId ? await getOrder(proof.orderId) : null;
  if (proof.orderId && !order) throw new Error('The order linked to this proof could not be found.');
  if (order && order.latestProofId && order.latestProofId !== proof.id) {
    throw new Error('This is not the latest payment proof for the order. Review the latest submission instead.');
  }
  if (order && !order.latestProofId) {
    const orderProofs = await getProofsByOrder(order.id);
    if (orderProofs[0]?.id !== proof.id) {
      throw new Error('This is not the latest payment proof for the order. Review the latest submission instead.');
    }
  }

  const batch = writeBatch(db);
  batch.update(docRef(COL, proof.id), {
    status,
    reviewedBy: reviewerId || null,
    reviewedAt: serverTimestamp(),
    reviewNote: note,
    updatedAt: serverTimestamp(),
  });

  if (proof.paymentId) {
    batch.update(docRef(COLLECTIONS.PAYMENTS, proof.paymentId), {
      status,
      reviewedBy: reviewerId || null,
      reviewedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  // Invoice installments may relate back to an order. Do not mark that order
  // paid until the invoice balance has actually reached zero.
  if (order && !proof.invoiceId) {
    const orderUpdate = {
      paymentStatus: status,
      latestProofId: proof.id,
      updatedAt: serverTimestamp(),
    };
    if (status === PROOF_STATUS.CONFIRMED) {
      orderUpdate.status = ORDER_STATUS.PAYMENT_CONFIRMED;
    }
    batch.update(docRef(COLLECTIONS.ORDERS, order.id), orderUpdate);
  }

  await batch.commit();
  return order;
}

/**
 * Seller/admin confirms a payment proof. The proof, payment ledger and order
 * payment state are committed together. A receipt is generated only after
 * that authoritative review batch succeeds.
 */
export async function confirmPaymentProof(proof, { reviewerId, business = null, note = '' } = {}) {
  const order = await commitProofReview(proof, PROOF_STATUS.CONFIRMED, { reviewerId, note });

  let invoice = null;
  if (proof.invoiceId) {
    invoice = await getInvoice(proof.invoiceId).catch(() => null);
    if (invoice) {
      invoice = await applyInvoicePayment(invoice, proof.amount).catch(() => invoice);
    }
  }

  let receipt = null;
  const invoiceSettled = invoice?.status === INVOICE_STATUS.PAID;
  if (order && (!proof.invoiceId || invoiceSettled)) {
    if (proof.invoiceId) {
      await patchDoc(COLLECTIONS.ORDERS, order.id, {
        paymentStatus: PAYMENT_STATUS.CONFIRMED,
        status: ORDER_STATUS.PAYMENT_CONFIRMED,
        latestProofId: proof.id,
      });
    }
    receipt = await generateReceiptForOrder(
      { ...order, paymentStatus: PAYMENT_STATUS.CONFIRMED, status: ORDER_STATUS.PAYMENT_CONFIRMED },
      {
        business,
        paymentMethod: proof.method,
        paymentReference: proof.transactionReference,
        amount: proof.invoiceId ? invoice.total : proof.amount,
      }
    ).catch(() => null);
  }

  if (proof.buyerId) {
    await createNotification({
      recipientId: proof.buyerId,
      title: 'Payment confirmed ✅',
      message: `Your payment of ${formatCurrency(Number(proof.amount) || 0, proof.currency || 'UGX')} for ${
        proof.orderNumber || proof.invoiceNumber || 'your order'
      } was confirmed${receipt?.id ? ' and your receipt is ready' : ''}.`,
      type: NOTIFICATION_TYPES.PAYMENTS,
      related: {
        paymentProofId: proof.id,
        orderId: proof.orderId || null,
        invoiceId: proof.invoiceId || null,
        receiptId: receipt?.id || null,
        paymentId: proof.paymentId || null,
        event: 'proof_confirmed',
        receiptNumber: receipt?.receiptNumber || '',
      },
    }).catch(() => {});
  }

  await recordAuditLog({
    actorId: reviewerId,
    action: 'payment_proof.confirmed',
    target: `paymentProofs/${proof.id}`,
    details: {
      orderId: proof.orderId,
      amount: proof.amount,
      transactionReference: proof.transactionReference,
      receiptId: receipt?.id || null,
    },
  }).catch(() => {});

  return { proof: { ...proof, status: PROOF_STATUS.CONFIRMED }, receipt, invoice };
}

/** Rejecting a proof leaves its order unpaid and preserves the review reason. */
export async function rejectPaymentProof(proof, { reviewerId, reason = '' } = {}) {
  await commitProofReview(proof, PROOF_STATUS.REJECTED, { reviewerId, note: reason });

  if (proof.buyerId) {
    await createNotification({
      recipientId: proof.buyerId,
      title: 'Payment proof rejected ⚠️',
      message: `Your payment proof for ${proof.orderNumber || 'your order'} was not accepted.${reason ? ` Reason: ${reason}` : ''} Please check the details and submit again.`,
      type: NOTIFICATION_TYPES.PAYMENTS,
      related: {
        paymentProofId: proof.id,
        orderId: proof.orderId,
        businessId: proof.businessId,
        event: 'proof_rejected',
        reason: String(reason || '').slice(0, 200),
      },
    }).catch(() => {});
  }

  await recordAuditLog({
    actorId: reviewerId,
    action: 'payment_proof.rejected',
    target: `paymentProofs/${proof.id}`,
    details: { orderId: proof.orderId, amount: proof.amount, reason },
  }).catch(() => {});

  return { ...proof, status: PROOF_STATUS.REJECTED };
}

export async function markProofUnderReview(proof, reviewerId) {
  await patchDoc(COL, proof.id, {
    status: PROOF_STATUS.UNDER_REVIEW,
    reviewedBy: reviewerId || null,
  });
  return { ...proof, status: PROOF_STATUS.UNDER_REVIEW };
}

/**
 * Seller/admin need more evidence before deciding (unclear screenshot, missing
 * reference, amount mismatch…). The proof stays open and the buyer is asked to
 * resubmit with the extra information — the order remains awaiting payment.
 */
export async function requestMoreInfo(proof, { reviewerId, note = '' } = {}) {
  await patchDoc(COL, proof.id, {
    status: PROOF_STATUS.MORE_INFO,
    reviewedBy: reviewerId || null,
    reviewedAt: serverTimestamp(),
    reviewNote: String(note || '').slice(0, 1000),
    updatedAt: serverTimestamp(),
  });
  if (proof.buyerId) {
    await createNotification({
      recipientId: proof.buyerId,
      title: 'More information needed 📝',
      message: `The seller needs more information about your payment proof for ${proof.orderNumber || proof.invoiceNumber || 'your order'}.${note ? ` Note: ${String(note).slice(0, 200)}` : ''} Please review and resubmit.`,
      type: NOTIFICATION_TYPES.PAYMENTS,
      related: {
        paymentProofId: proof.id,
        orderId: proof.orderId || null,
        invoiceId: proof.invoiceId || null,
        businessId: proof.businessId || null,
        event: 'proof_more_info',
        reason: String(note || '').slice(0, 200),
      },
    }).catch(() => {});
  }
  await recordAuditLog({
    actorId: reviewerId,
    action: 'payment_proof.more_info',
    target: `paymentProofs/${proof.id}`,
    details: { orderId: proof.orderId, note: String(note || '').slice(0, 200) },
  }).catch(() => {});
  return { ...proof, status: PROOF_STATUS.MORE_INFO };
}
