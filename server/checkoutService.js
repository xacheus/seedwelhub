// Trusted checkout — the ONLY path that creates orders when the Admin SDK is
// configured.
//
// Everything money-related is recomputed here from live Firestore documents
// (catalogue prices + the shared promotion engine in src/utils/promotions.js).
// Client totals are never stored; a client `price` is used only to detect
// changes and fail the checkout with a clear message.
//
// The service also performs the oversell-safe stock decrement (transaction),
// writes the buyer/seller notifications, and hands the finished order to the
// email dispatcher. It is invoked by `api/checkout.js`; the client falls back
// to the legacy client-side `placeOrder` only when this server is not
// configured (local development).

import {
  resolveCheckoutItems,
  validateBuyerInfo,
  CheckoutError,
} from '../src/utils/checkoutPolicy.js';
import { generateOrderNumber } from '../src/utils/ids.js';

export const ORDER_STATUS_PLACED = 'Order Placed';

/**
 * Load the catalogue documents referenced by `lines`.
 * @returns {Promise<Object>} map of `product:<id>` / `service:<id>` → doc
 */
export async function loadCatalog(adminDb, lines) {
  const catalog = {};
  const unique = new Map();
  for (const line of lines || []) {
    const refType = line?.type === 'service' || line?.refType === 'service' ? 'service' : 'product';
    const refId = String(line?.refId || line?.productId || line?.serviceId || '').trim();
    if (refId) unique.set(`${refType}:${refId}`, { refType, refId });
  }
  await Promise.all(
    [...unique.values()].map(async ({ refType, refId }) => {
      const collection = refType === 'service' ? 'services' : 'products';
      const snap = await adminDb.collection(collection).doc(refId).get();
      if (snap.exists) {
        const doc = { id: snap.id, ...snap.data() };
        catalog[`${refType}:${refId}`] = doc;
        catalog[refId] = doc;
      }
    })
  );
  return catalog;
}

/** Live promotions (the same resolve/verify rules the client applies). */
export async function loadActivePromotions(adminDb, now = Date.now()) {
  const snap = await adminDb.collection('promotions').orderBy('createdAt', 'desc').limit(100).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

/**
 * Create one order (single seller) with authoritative pricing.
 *
 * @param {object} input
 * @param {FirebaseFirestore.Firestore} input.adminDb
 * @param {string} input.buyerId        verified from the ID token
 * @param {Array}  input.lines          requested items
 * @param {object} input.buyer          { buyerName, buyerPhone, paymentMethod, address, note }
 * @param {number} [input.deliveryFee]  requested (clamped to the seller's setting)
 * @param {object} [input.extra]        fulfilment choices etc.
 */
export async function createTrustedOrder({
  adminDb,
  buyerId,
  lines,
  buyer,
  deliveryFee = 0,
  extra = {},
  now = Date.now(),
}) {
  const buyerInfo = validateBuyerInfo(buyer);
  const catalog = await loadCatalog(adminDb, lines);
  const promotions = await loadActivePromotions(adminDb, now);

  // Delivery fee is the SELLER's configured fee for their business — never a
  // client-supplied number.
  const probe = Object.values(catalog).find((doc) => doc && doc.id);
  const businessId = probe?.businessId || null;
  let delivery = 0;
  if (extra.fulfillment === 'delivery' && businessId) {
    const businessSnap = await adminDb.collection('businesses').doc(businessId).get();
    delivery = businessSnap.exists
      ? Math.max(0, Math.round(Number(businessSnap.data().deliveryFee) || 0))
      : 0;
  }

  const { items, totals, currency } = resolveCheckoutItems({
    lines,
    catalog,
    promotions,
    now,
    deliveryFee: delivery,
  });

  const sellerId = items[0].ownerId;
  if (!sellerId) throw new CheckoutError('no-seller', 'We could not identify the seller for this order.');
  if (sellerId === buyerId) {
    throw new CheckoutError('own-listing', 'You cannot place an order with your own listing.');
  }

  // The chosen payment method must be one the seller actually accepts (or a
  // general method when the seller has not configured any yet).
  if (items[0].businessId) {
    const methodsSnap = await adminDb
      .collection('paymentMethods')
      .where('businessId', '==', items[0].businessId)
      .get();
    const accepted = methodsSnap.docs
      .map((d) => d.data())
      .filter((m) => m.isActive !== false)
      .map((m) => String(m.type || ''));
    const channelSnap = await adminDb.collection('paymentChannels').where('isActive', '==', true).get();
    for (const channel of channelSnap.docs) {
      accepted.push(String(channel.data().type || ''), String(channel.id));
    }
    const chosen = buyerInfo.paymentMethod;
    if (accepted.length && !accepted.includes(chosen)) {
      throw new CheckoutError(
        'payment-method-unavailable',
        'That payment method is not available from this seller. Choose another method.'
      );
    }
  }

  // Suspended buyers and sellers cannot trade.
  for (const uid of [buyerId, sellerId]) {
    const userSnap = await adminDb.collection('users').doc(uid).get();
    const status = userSnap.exists ? userSnap.data().accountStatus : 'active';
    if (status === 'suspended' || status === 'banned') {
      throw new CheckoutError('account-restricted', 'This account is restricted and cannot place or receive orders.');
    }
  }

  const orderRef = adminDb.collection('orders').doc();
  const orderNumber = generateOrderNumber(Math.floor(Math.random() * 9999));
  const order = {
    orderNumber,
    buyerId,
    buyerName: buyerInfo.buyerName,
    buyerPhone: buyerInfo.buyerPhone,
    address: buyerInfo.address,
    note: buyerInfo.note,
    paymentMethod: buyerInfo.paymentMethod,
    businessId: items[0].businessId || null,
    businessName: items[0].businessName || extra.businessName || '',
    ownerId: sellerId,
    items,
    currency,
    subtotal: totals.subtotal,
    deliveryFee: totals.deliveryFee,
    total: totals.total,
    status: ORDER_STATUS_PLACED,
    paymentStatus: 'pending',
    fulfillment: extra.fulfillment || 'pickup',
    createdAt: now,
    updatedAt: now,
    serverValidated: true,
  };

  // ---- Oversell-safe stock decrement + order write, one transaction ----
  await adminDb.runTransaction(async (tx) => {
    const productRefs = items
      .filter((item) => item.productId)
      .map((item) => adminDb.collection('products').doc(item.productId));
    const snaps = await Promise.all(productRefs.map((ref) => tx.get(ref)));
    const updates = [];
    snaps.forEach((snap, index) => {
      if (!snap.exists) return;
      const data = snap.data();
      const rawStock = data.stock;
      const tracked = rawStock == null || rawStock === '' ? null : Number(rawStock);
      if (tracked == null || !Number.isFinite(tracked)) return; // untracked stock
      const wanted = items.filter((i) => i.productId === productRefs[index].id)
        .reduce((sum, i) => sum + i.quantity, 0);
      if (tracked < wanted) {
        throw new CheckoutError(
          'insufficient-stock',
          `Only ${Math.max(0, tracked)} of ${data.name || 'an item'} remain.`,
          { refId: productRefs[index].id }
        );
      }
      updates.push({ ref: productRefs[index], next: tracked - wanted });
    });
    for (const update of updates) {
      tx.update(update.ref, { stock: update.next, updatedAt: new Date(now) });
    }
    tx.set(orderRef, order);
  });

  // Legacy mirror so order-item consumers keep working.
  for (const item of items) {
    await adminDb.collection('orderItems').add({
      orderId: orderRef.id,
      businessId: order.businessId,
      buyerId,
      ownerId: sellerId,
      ...item,
      createdAt: new Date(now),
    });
  }

  return { id: orderRef.id, ...order };
}

/** Standard buyer/seller notifications for a freshly created order. */
export async function notifyOrderPlaced(adminDb, order, { sendNotification }) {
  const quantity = (order.items || []).reduce((sum, item) => sum + (item.quantity || 0), 0);
  const itemLabel = order.items?.[0]?.name || 'your item';
  const related = {
    orderId: order.id,
    orderNumber: order.orderNumber,
    businessId: order.businessId || null,
    businessName: order.businessName || '',
    buyerId: order.buyerId,
    ownerId: order.ownerId,
  };
  await sendNotification({
    recipientId: order.ownerId,
    title: 'New order 🛒',
    message: `${order.buyerName || 'A buyer'} placed an order for ${itemLabel} (${quantity} item${quantity === 1 ? '' : 's'}).`,
    type: 'orders',
    related,
  }).catch(() => {});
  await sendNotification({
    recipientId: order.buyerId,
    title: 'Order placed ✅',
    message: `Your order ${order.orderNumber} was placed for ${quantity} item${quantity === 1 ? '' : 's'}. Follow the payment steps on the order page.`,
    type: 'orders',
    related,
  }).catch(() => {});
}

export { CheckoutError };
