import { createDoc, getById, patchDoc, queryOnce, countDocuments } from './_base';
import { where, orderBy, limit } from '../firebase/firestore';
import { COLLECTIONS, PAYMENT_STATUS } from '../utils/constants';

const COL = COLLECTIONS.PAYMENTS;

export function getPayment(id) {
  return getById(COL, id);
}

export function getPaymentsByBuyer(buyerId, count = 50) {
  return queryOnce(COL, [where('buyerId', '==', buyerId)], {
    orderBy: ['createdAt', 'desc'],
    limit: Math.min(200, Math.max(1, Number(count) || 50)),
  });
}

export function getPaymentsByBusiness(businessId, count = 50) {
  return queryOnce(COL, [where('businessId', '==', businessId)], {
    orderBy: ['createdAt', 'desc'],
    limit: Math.min(200, Math.max(1, Number(count) || 50)),
  });
}

export async function createPayment(data) {
  return createDoc(COL, {
    ...data,
    status: PAYMENT_STATUS.PENDING,
  });
}

export async function updatePaymentStatus(id, status) {
  return patchDoc(COL, id, { status });
}

export async function countPayments() {
  return countDocuments(COL);
}

export function getPendingPayments(count = 50) {
  return queryOnce(COL, [where('status', '==', PAYMENT_STATUS.PENDING)], {
    orderBy: ['createdAt', 'desc'],
    limit: Math.min(200, Math.max(1, Number(count) || 50)),
  });
}

export async function getPaymentInstructions(businessId) {
  const methods = await queryOnce(
    COLLECTIONS.PAYMENT_METHODS,
    [where('businessId', '==', businessId)],
    { orderBy: ['createdAt', 'asc'], limit: 50 }
  );
  return methods;
}

export function getPaymentsByOwner(ownerId, count = 50) {
  return queryOnce(COL, [where('ownerId', '==', ownerId)], {
    orderBy: ['createdAt', 'desc'],
    limit: Math.min(200, Math.max(1, Number(count) || 50)),
  });
}

export function getPaymentsByOrder(orderId) {
  return queryOnce(COL, [where('orderId', '==', orderId)], {
    orderBy: ['createdAt', 'desc'],
    limit: 20,
  });
}

export function getPayment_ByReference(reference) {
  return queryOnce(COL, [where('transactionReference', '==', reference)], { limit: 5 });
}

/**
 * Duplicate transaction-reference detection.
 *
 * The same bank/mobile-money reference being submitted against more than one
 * order is one of the strongest signals of a recycled payment screenshot, so
 * the reference is checked before a seller confirms a proof.
 */
export async function findDuplicateReferences(reference, excludeOrderId = null) {
  if (!reference) return [];
  const matches = await queryOnce(COL, [
    where('transactionReference', '==', String(reference).trim()),
  ], { limit: 25 }).catch(() => []);
  return (matches || []).filter((payment) => payment.orderId !== excludeOrderId);
}
