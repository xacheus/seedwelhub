// Trusted checkout calculations.
//
// Pure domain logic with no Firebase, no React and no network so the SAME code
// runs in the browser (order summary), on the server (`api/checkout.js` — the
// authoritative recalculation) and in the verification suite.
//
// Trust boundary: the browser may display any numbers it likes, but an order is
// only ever created from `resolveCheckoutItems()` output — every line is
// re-priced from the live catalogue document and the live promotion schedule,
// never from a client-supplied total. A client-supplied `unitPrice` is accepted
// only as a *claim* to compare against; a mismatch fails the checkout with a
// "price changed" error so the cart can refresh instead of silently charging a
// different amount.

import {
  promotionForProduct,
  applyPromotion,
  activePromotions,
} from './promotions.js';

export const CHECKOUT_LIMITS = {
  maxItems: 50,
  maxQuantity: 10000,
  maxDeliveryFee: 100000000,
  nameMax: 120,
  phoneMax: 40,
  addressMax: 500,
  noteMax: 1000,
  paymentMethodMax: 60,
};

export class CheckoutError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    this.name = 'CheckoutError';
    Object.assign(this, extra);
  }
}

function roundMoney(value) {
  // Whole-unit money (see utils/promotions.js): avoids float drift so
  // subtotal + deliveryFee === total exactly.
  return Math.round(Number(value) || 0);
}

/** Normalise one requested cart line into `{ refType, refId, quantity }`. */
export function normalizeRequestedLine(line) {
  if (!line || typeof line !== 'object') return null;
  const refType = line.type === 'service' || line.refType === 'service' ? 'service' : 'product';
  const refId = String(line.refId || line.productId || line.serviceId || '').trim();
  const quantity = Math.floor(Number(line.quantity) || 0);
  if (!refId || quantity < 1) return null;
  return {
    refType,
    refId,
    quantity: Math.min(quantity, CHECKOUT_LIMITS.maxQuantity),
    // Optional client claim used ONLY for change detection.
    claimedUnitPrice: line.price != null && line.price !== '' ? Number(line.price) : null,
  };
}

/**
 * Compute the order totals from already-authoritative items.
 * `items` is the output of `resolveCheckoutItems` (or any list with numeric
 * `price`/`quantity`).
 */
export function computeTotals(items, deliveryFee = 0) {
  const subtotal = roundMoney(
    (items || []).reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.quantity) || 0), 0)
  );
  const delivery = roundMoney(Math.max(0, Number(deliveryFee) || 0));
  return {
    subtotal,
    deliveryFee: delivery,
    total: subtotal + delivery,
  };
}

function availabilityOf(doc, refType) {
  if (!doc) return 'missing';
  const status = String(doc.status || 'active').toLowerCase();
  if (status === 'hidden' || status === 'deleted' || status === 'archived') return 'hidden';
  const availability = String(doc.availability || 'available').toLowerCase();
  if (availability === 'out_of_stock') return 'out_of_stock';
  if (refType === 'service') return 'ok';
  const stock = doc.stock == null || doc.stock === '' ? null : Number(doc.stock);
  if (stock != null && Number.isFinite(stock) && stock <= 0) return 'out_of_stock';
  return 'ok';
}

/**
 * Re-price and validate requested lines against the live catalogue.
 *
 * @param {object} input
 * @param {Array}  input.lines      requested lines (`normalizeRequestedLine` output ok)
 * @param {object} input.catalog    map of `${refType}:${refId}` → catalogue doc
 * @param {Array}  [input.promotions] live promotion documents (already resolved or raw)
 * @param {number} [input.now]      clock override for schedule checks
 * @param {number} [input.deliveryFee]
 * @returns {{ items, totals, currency }}
 * @throws {CheckoutError} with a user-facing message and machine code
 */
export function resolveCheckoutItems({ lines, catalog, promotions = [], now = Date.now(), deliveryFee = 0 }) {
  const requested = (lines || []).map(normalizeRequestedLine).filter(Boolean);
  if (!requested.length) {
    throw new CheckoutError('empty-order', 'Your order has no items.');
  }
  if (requested.length > CHECKOUT_LIMITS.maxItems) {
    throw new CheckoutError('too-many-items', `An order can contain at most ${CHECKOUT_LIMITS.maxItems} items.`);
  }

  const livePromotions = activePromotions(promotions, now);
  const items = [];
  let currency = '';

  for (const line of requested) {
    const key = `${line.refType}:${line.refId}`;
    const doc = catalog ? catalog[key] || catalog[line.refId] : null;
    if (!doc || !doc.id) {
      throw new CheckoutError('item-missing', 'One of the items in your order is no longer available.');
    }
    const availability = availabilityOf(doc, line.refType);
    if (availability === 'hidden') {
      throw new CheckoutError('item-hidden', `${doc.name || 'A listing'} is no longer available.`);
    }
    if (availability === 'out_of_stock') {
      throw new CheckoutError('out-of-stock', `${doc.name || 'A listing'} is out of stock.`);
    }

    const stock = doc.stock == null || doc.stock === '' ? null : Number(doc.stock);
    if (stock != null && Number.isFinite(stock) && stock < line.quantity) {
      throw new CheckoutError(
        'insufficient-stock',
        `Only ${Math.max(0, Math.floor(stock))} ${doc.unit || 'unit(s)'} of ${doc.name || 'this item'} remain.`,
        { refId: line.refId, available: Math.max(0, Math.floor(stock)) }
      );
    }

    // The only price that exists: the live document, re-priced through the
    // promotion engine (which re-checks the schedule and refuses fake deals).
    // Services may publish their rate as `rate` instead of `price`; unpriced
    // services stay valid as enquiry orders (price 0), exactly like the
    // service request form has always worked.
    const pricedDoc = doc.price != null && doc.price !== '' ? doc : { ...doc, price: doc.rate };
    const promotion = promotionForProduct(doc.id, livePromotions, now);
    const priced = applyPromotion(pricedDoc, promotion);
    const rawPrice = priced.price != null && priced.price !== '' ? Number(priced.price) : NaN;
    const unitPrice = Number.isFinite(rawPrice) ? roundMoney(rawPrice) : NaN;
    const isServiceEnquiry = line.refType === 'service' && (!Number.isFinite(unitPrice) || unitPrice === 0);
    if (!isServiceEnquiry && (!Number.isFinite(unitPrice) || unitPrice <= 0)) {
      throw new CheckoutError('invalid-price', `${doc.name || 'An item'} has no valid price.`);
    }
    const effectivePrice = isServiceEnquiry ? 0 : unitPrice;
    if (line.claimedUnitPrice != null && Number.isFinite(line.claimedUnitPrice)) {
      if (roundMoney(line.claimedUnitPrice) !== effectivePrice) {
        throw new CheckoutError(
          'price-changed',
          `The price of ${doc.name || 'an item'} has changed. Review your updated order before continuing.`,
          { refId: line.refId, currentPrice: effectivePrice }
        );
      }
    }

    const itemCurrency = String(doc.currency || doc.businessCurrency || '').toUpperCase();
    if (!currency) currency = itemCurrency;
    else if (itemCurrency && itemCurrency !== currency) {
      throw new CheckoutError('mixed-currency', 'All items in one order must use the same currency.');
    }

    items.push({
      type: line.refType,
      productId: line.refType === 'product' ? doc.id : null,
      serviceId: line.refType === 'service' ? doc.id : null,
      sku: doc.sku || '',
      name: doc.name || 'Item',
      price: effectivePrice,
      quantity: line.quantity,
      unit: doc.unit || 'piece',
      image: doc.image || (Array.isArray(doc.images) ? doc.images[0] : '') || '',
      ownerId: doc.ownerId || '',
      businessId: doc.businessId || null,
      businessName: doc.businessName || doc.sellerName || '',
    });
  }

  // One order = one seller. Mixed carts are split into separate orders by the
  // client before calling checkout.
  const ownerIds = new Set(items.map((i) => i.ownerId).filter(Boolean));
  const businessIds = new Set(items.map((i) => i.businessId || ''));
  if (ownerIds.size > 1 || businessIds.size > 1) {
    throw new CheckoutError('mixed-seller', 'One order can only contain items from a single seller.');
  }

  const totals = computeTotals(items, deliveryFee);
  return { items, totals, currency: currency || 'UGX' };
}

/** Validate the buyer details that sellers need to fulfil the order. */
export function validateBuyerInfo({ buyerName, buyerPhone, paymentMethod, address = '', note = '' }) {
  const name = String(buyerName || '').trim();
  const phone = String(buyerPhone || '').trim();
  const method = String(paymentMethod || '').trim();
  if (!name || name.length > CHECKOUT_LIMITS.nameMax) {
    throw new CheckoutError('buyer-name', 'Enter your full name so the seller can confirm your order.');
  }
  if (!phone || phone.length > CHECKOUT_LIMITS.phoneMax) {
    throw new CheckoutError('buyer-phone', 'Enter a phone number so the seller can reach you about delivery.');
  }
  if (!method || method.length > CHECKOUT_LIMITS.paymentMethodMax) {
    throw new CheckoutError('payment-method', 'Choose a payment method to continue.');
  }
  if (String(address || '').length > CHECKOUT_LIMITS.addressMax) {
    throw new CheckoutError('address-too-long', 'The delivery address is too long.');
  }
  if (String(note || '').length > CHECKOUT_LIMITS.noteMax) {
    throw new CheckoutError('note-too-long', 'The order note is too long.');
  }
  return {
    buyerName: name,
    buyerPhone: phone,
    paymentMethod: method,
    address: String(address || '').trim(),
    note: String(note || '').trim(),
  };
}
