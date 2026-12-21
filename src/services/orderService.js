import { countDocuments, createDoc, getById, patchDoc, queryOnce } from './_base';
import { where, serverTimestamp, runTransaction, doc, db } from '../firebase/firestore';
import { COLLECTIONS, ORDER_STATUS } from '../utils/constants';
import { generateOrderNumber } from '../utils/ids';
import { createNotification } from './notificationService';
import { formatCurrency } from '../utils/format';
import { DEFAULT_CURRENCY, currencyCode } from '../utils/constants';
import { apiFetch, canFallback } from './_api';
import { recordAuditLog } from './adminService';

const COL = COLLECTIONS.ORDERS;
const ITEMS = COLLECTIONS.ORDER_ITEMS;

export function getOrder(id) {
  return getById(COL, id);
}

export function getOrdersByBuyer(buyerId, count = 50) {
  return queryOnce(COL, [where('buyerId', '==', buyerId)], {
    orderBy: ['createdAt', 'desc'],
    limit: count,
  });
}

export function getOrdersByBusiness(businessId, count = 50) {
  return queryOnce(COL, [where('businessId', '==', businessId)], {
    orderBy: ['createdAt', 'desc'],
    limit: count,
  });
}

// Orders placed directly against a seller who may not have a business profile
// yet (product/service ownerId). The Firestore rules allow seller access via
// the ownerId field, so these are visible in the seller experience too.
export function getOrdersByOwner(ownerId, count = 50) {
  return queryOnce(COL, [where('ownerId', '==', ownerId)], {
    orderBy: ['createdAt', 'desc'],
    limit: count,
  });
}

export async function createOrder({ buyerId, businessId, items, ...data }) {
  const orderNumber = generateOrderNumber();
  const order = await createDoc(COL, {
    orderNumber,
    buyerId,
    businessId,
    ...data,
    status: ORDER_STATUS.PLACED,
    paymentStatus: 'pending',
    // Keep the item list on the order document too, so order detail pages do
    // not need a second read to show what was purchased.
    items: Array.isArray(items) ? items : [],
    total: data.total != null ? data.total : calculateTotal(items),
  });

  if (Array.isArray(items)) {
    for (const item of items) {
      await createDoc(ITEMS, {
        orderId: order.id,
        businessId,
        buyerId,
        ownerId: data.ownerId || null,
        ...item,
      });
    }
  }
  return order;
}

// Places an order and creates the in-app notifications for both the buyer and
// the seller/provider. Kept in the order service so every "buy" / "request"
// entry point gets the same behavior.
//
// Trust: when the deployment has a configured server, the order is created by
// `api/checkout.js`, which re-prices every line from live catalogue documents
// (src/utils/checkoutPolicy.js), validates stock, delivery fees and payment
// methods server-side, decrements stock transactionally and writes the
// notifications. Client-supplied totals are never stored. The client-side path
// below remains ONLY as the local-development fallback (501 / no server) and
// is what the offline verification suites exercise.
export async function placeOrder(input) {
  const result = await apiFetch('/api/checkout', {
    body: {
      lines: (input.items || []).map((item) => ({
        type: item.type === 'service' ? 'service' : 'product',
        refId: item.productId || item.serviceId,
        quantity: item.quantity,
        price: item.price,
      })),
      buyerName: input.buyerName,
      buyerPhone: input.buyerPhone,
      paymentMethod: input.paymentMethod,
      address: input.address,
      note: input.note,
      fulfillment: input.fulfillmentMethod === 'delivery' ? 'delivery' : 'pickup',
      businessName: input.businessName || '',
    },
  });
  if (result.ok && result.json?.order) return result.json.order;
  if (!canFallback(result)) {
    const message =
      result.json?.message ||
      (result.status === 429
        ? 'Too many orders placed in a short time. Please wait a moment and try again.'
        : 'Could not place the order. Please try again.');
    const error = new Error(message);
    error.code = result.json?.error || 'checkout-failed';
    throw error;
  }
  return placeOrderLocal(input);
}

export async function placeOrderLocal({
  buyerId,
  businessId,
  businessName,
  ownerId,
  items,
  buyerName = '',
  buyerPhone = '',
  address = '',
  paymentMethod = '',
  note = '',
  deliveryFee = 0,
  currency = 'UGX',
  ...extra
}) {
  const normalizedItems = (items || []).map((item) => ({
    ...item,
    price: Number(item.price) || 0,
    quantity: Math.max(1, Number(item.quantity) || 1),
  }));
  const delivery = Number(deliveryFee) || 0;
  const subtotal = calculateTotal(normalizedItems);
  const total = subtotal + delivery;
  const orderCurrency = currencyCode(currency) || DEFAULT_CURRENCY;

  // Stock is decremented before the order exists (same invariant as the
  // server's transactional checkout) so the local fallback path can never
  // oversell either. Products without a `stock` field are not stock-tracked.
  for (const item of normalizedItems) {
    if (!item.productId || item.type === 'service') continue;
    // eslint-disable-next-line no-await-in-loop
    await runTransaction(db, async (tx) => {
      const ref = doc(db, COLLECTIONS.PRODUCTS, item.productId);
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      const data = snap.data();
      if (!data || data.stock == null) return;
      const next = Number(data.stock) - item.quantity;
      if (next < 0) {
        const error = new Error(`Not enough stock for ${item.name || 'this item'} — only ${data.stock} left.`);
        error.code = 'out-of-stock';
        throw error;
      }
      tx.update(ref, { stock: next });
    });
  }

  const order = await createOrder({
    ...extra,
    buyerId,
    businessId,
    businessName,
    ownerId,
    buyerName,
    buyerPhone,
    address,
    paymentMethod,
    note,
    currency: currencyCode(currency),
    subtotal,
    deliveryFee: delivery,
    total,
    items: normalizedItems,
  });

  const quantity = normalizedItems.reduce((sum, item) => sum + item.quantity, 0);
  const itemLabel = normalizedItems[0]?.name || 'your item';
  const related = { orderId: order.id, orderNumber: order.orderNumber, businessId, businessName, buyerId, ownerId };

  if (ownerId && ownerId !== buyerId) {
    await createNotification({
      recipientId: ownerId,
      title: 'New order 🛒',
      message: `${buyerName || 'A buyer'} placed an order for ${itemLabel} (${quantity} item${quantity === 1 ? '' : 's'}). Total ${formatCurrency(total, orderCurrency)}.`,
      type: 'orders',
      related,
    }).catch(() => {});
  }

  await createNotification({
    recipientId: buyerId,
    title: 'Order placed ✅',
    message: `Your order ${order.orderNumber} was placed for ${quantity} item${quantity === 1 ? '' : 's'} — total ${formatCurrency(total, orderCurrency)}.`,
    type: 'orders',
    related,
  }).catch(() => {});

  return order;
}

export async function updateOrderStatus(id, status) {
  return patchDoc(COL, id, { status });
}

export async function updateOrderPaymentStatus(id, paymentStatus) {
  return patchDoc(COL, id, { paymentStatus });
}

// ---------------------------------------------------------------------------
// Fulfilment lifecycle — dispatch, delivery confirmation, completion, issues.
//
// Each transition writes only the fields Firestore rules allow for that actor
// (seller: tracking/courier/instructions + fulfilment statuses; buyer:
// Delivered/Completed + issue reports) and notifies the other party through
// the trusted notification hub.
// ---------------------------------------------------------------------------

/** Seller records dispatch details and moves the order to "Shipped". */
export async function dispatchOrder(order, { trackingNumber = '', courierName = '', deliveryInstructions = '' } = {}, actorId = null) {
  const update = {
    status: ORDER_STATUS.SHIPPED,
    dispatchedAt: serverTimestamp(),
  };
  if (String(trackingNumber).trim()) update.trackingNumber = String(trackingNumber).trim().slice(0, 120);
  if (String(courierName).trim()) update.courierName = String(courierName).trim().slice(0, 120);
  if (String(deliveryInstructions).trim()) update.deliveryInstructions = String(deliveryInstructions).trim().slice(0, 1000);
  await patchDoc(COL, order.id, update);
  await recordAuditLog({
    actorId,
    action: 'order.dispatched',
    target: `orders/${order.id}`,
    details: { orderNumber: order.orderNumber, courierName: update.courierName || '', trackingNumber: update.trackingNumber || '' },
  }).catch(() => {});
  if (order.buyerId) {
    await createNotification({
      recipientId: order.buyerId,
      title: 'Order dispatched 🚚',
      message: `Order ${order.orderNumber} has been dispatched${update.courierName ? ` with ${update.courierName}` : ''}${update.trackingNumber ? ` (tracking ${update.trackingNumber})` : ''}.`,
      type: 'orders',
      related: { orderId: order.id, orderNumber: order.orderNumber, event: 'order_dispatched' },
    }).catch(() => {});
  }
  return { ...order, ...update };
}

/** Seller (or admin) moves the order through processing/ready/out-for-delivery. */
export async function updateOrderFulfillment(order, status, actorId = null) {
  await patchDoc(COL, order.id, { status });
  await recordAuditLog({
    actorId,
    action: 'order.status',
    target: `orders/${order.id}`,
    details: { orderNumber: order.orderNumber, status },
  }).catch(() => {});
  if (order.buyerId) {
    await createNotification({
      recipientId: order.buyerId,
      title: `Order update: ${status}`,
      message: `Order ${order.orderNumber} is now ${status.toLowerCase()}.`,
      type: 'orders',
      related: { orderId: order.id, orderNumber: order.orderNumber },
    }).catch(() => {});
  }
  return { ...order, status };
}

/** Buyer confirms the goods arrived → order becomes "Delivered". */
export async function confirmDelivery(order, buyerId) {
  await patchDoc(COL, order.id, {
    status: ORDER_STATUS.DELIVERED,
    deliveredAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await recordAuditLog({
    actorId: buyerId,
    action: 'order.delivery_confirmed',
    target: `orders/${order.id}`,
    details: { orderNumber: order.orderNumber },
  }).catch(() => {});
  const sellerId = order.ownerId;
  if (sellerId && sellerId !== buyerId) {
    await createNotification({
      recipientId: sellerId,
      title: 'Delivery confirmed ✅',
      message: `The buyer confirmed delivery of order ${order.orderNumber}. You can mark it complete.`,
      type: 'orders',
      related: { orderId: order.id, orderNumber: order.orderNumber, event: 'order_delivered' },
    }).catch(() => {});
  }
  return { ...order, status: ORDER_STATUS.DELIVERED };
}

/** Either party marks a delivered order complete. */
export async function completeOrder(order, actorId) {
  await patchDoc(COL, order.id, {
    status: ORDER_STATUS.COMPLETED,
    completedAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  await recordAuditLog({
    actorId,
    action: 'order.completed',
    target: `orders/${order.id}`,
    details: { orderNumber: order.orderNumber },
  }).catch(() => {});
  const other = actorId === order.buyerId ? order.ownerId : order.buyerId;
  if (other) {
    await createNotification({
      recipientId: other,
      title: 'Order completed 🎉',
      message: `Order ${order.orderNumber} has been marked complete.`,
      type: 'orders',
      related: { orderId: order.id, orderNumber: order.orderNumber, event: 'order_completed' },
    }).catch(() => {});
  }
  return { ...order, status: ORDER_STATUS.COMPLETED };
}

/** Buyer reports a fulfilment problem without changing payment state. */
export async function reportOrderIssue(order, { issue = 'other', note = '' }, buyerId) {
  const safeIssue = String(issue).slice(0, 40);
  await patchDoc(COL, order.id, {
    issue: safeIssue,
    issueNote: String(note || '').slice(0, 1000),
    updatedAt: serverTimestamp(),
  });
  await recordAuditLog({
    actorId: buyerId,
    action: 'order.issue_reported',
    target: `orders/${order.id}`,
    details: { orderNumber: order.orderNumber, issue: safeIssue },
  }).catch(() => {});
  const sellerId = order.ownerId;
  if (sellerId && sellerId !== buyerId) {
    await createNotification({
      recipientId: sellerId,
      title: 'Buyer reported a problem ⚠️',
      message: `A problem was reported on order ${order.orderNumber}: ${ORDER_ISSUE_LABELS[safeIssue] || safeIssue}. Open the order to respond.`,
      type: 'orders',
      related: { orderId: order.id, orderNumber: order.orderNumber, event: 'order_issue' },
    }).catch(() => {});
  }
  return { ...order, issue: safeIssue };
}

const ORDER_ISSUE_LABELS = {
  not_arrived: 'Product has not arrived',
  damaged: 'Product arrived damaged',
  wrong_item: 'Wrong or incomplete product',
  not_as_described: 'Not as described',
  other: 'Something else',
};

export function getOrderItems(orderId) {
  return queryOnce(ITEMS, [where('orderId', '==', orderId)], { limit: 100 });
}

function calculateTotal(items) {
  return (items || []).reduce(
    (sum, it) => sum + (Number(it.price) || 0) * (Number(it.quantity) || 0),
    0
  );
}

export async function countOrders() {
  return countDocuments(COL);
}
