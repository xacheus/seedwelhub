import { createDoc, getById, patchDoc, queryOnce } from './_base';
import { where, orderBy, limit } from '../firebase/firestore';
import { COLLECTIONS, NOTIFICATION_TYPES } from '../utils/constants';
import { createNotification } from './notificationService';
import { getBusiness } from './businessService';

const COL = COLLECTIONS.REVIEWS;

export function getReviewsForBusiness(businessId, count = 50) {
  return queryOnce(COL, [where('businessId', '==', businessId)], {
    orderBy: ['createdAt', 'desc'],
    limit: Math.min(150, Math.max(1, Number(count) || 50)),
  });
}

export function getReviewsForProduct(productId, count = 50) {
  return queryOnce(COL, [where('productId', '==', productId)], {
    orderBy: ['createdAt', 'desc'],
    limit: Math.min(150, Math.max(1, Number(count) || 50)),
  });
}

export async function createReview({
  businessId,
  productId,
  authorId,
  rating,
  comment = '',
  authorName = '',
  authorPhoto = '',
}) {
  // Genuine-purchase gating: only a buyer who actually received the product /
  // service may review it. This is checked here in the service (the UI can be
  // bypassed) against the buyer's own orders.
  const verified = await verifyPurchase({ authorId, productId, businessId });
  if (!verified) {
    const error = new Error('You can only review products or services you have bought and received.');
    error.code = 'review/require-purchase';
    throw error;
  }

  const review = await createDoc(COL, {
    businessId,
    productId,
    authorId,
    rating,
    comment,
    authorName,
    authorPhoto,
    verifiedPurchase: true,
  });

  // Keep the listing/business rating aggregates truthful — the UI reads
  // `rating` + `reviewCount`, which were previously never updated.
  await recomputeAggregates({ productId, businessId }).catch(() => {});

  // Seller activity: let the business owner know a customer left a review.
  // Fire-and-forget so a notification failure never blocks posting a review.
  notifyBusinessOwner({
    businessId,
    productId,
    reviewId: review.id,
    authorId,
    authorName,
    rating,
  }).catch(() => {});

  return review;
}

/** Statuses that count as "genuinely received". */
export const PURCHASE_VERIFIED_STATUSES = ['Delivered', 'Completed'];

async function verifyPurchase({ authorId, productId, businessId }) {
  if (!authorId) return false;
  const orders = await queryOnce(COLLECTIONS.ORDERS, [where('buyerId', '==', authorId)], {
    orderBy: ['createdAt', 'desc'],
    limit: 100,
  });
  return orders.some((order) => {
    if (!PURCHASE_VERIFIED_STATUSES.includes(order.status)) return false;
    if (productId) {
      return (order.items || []).some((item) => item.productId === productId);
    }
    return order.businessId === businessId;
  });
}

/**
 * Recompute `rating` + `reviewCount` on the product and its business from the
 * stored reviews. Simple read-modify-write over the review set — a product's
 * review count is small, and the aggregate is always derived from truth rather
 * than incremented blindly.
 */
export async function recomputeAggregates({ productId = null, businessId = null } = {}) {
  const results = {};
  if (productId) {
    // Explicit unbounded:true — rating averages must cover EVERY review of
    // this product/business, never a default 200-doc window. Still NO server
    // `orderBy` (index-free).
    const reviews = await queryOnce(COL, [where('productId', '==', productId)], { unbounded: true });
    results.product = await writeAggregate(COLLECTIONS.PRODUCTS, productId, reviews);
  }
  if (businessId) {
    const reviews = await queryOnce(COL, [where('businessId', '==', businessId)], { unbounded: true });
    results.business = await writeAggregate(COLLECTIONS.BUSINESSES, businessId, reviews);
  }
  return results;
}

async function writeAggregate(collection, id, reviews) {
  const count = reviews.length;
  const average = count
    ? Math.round((reviews.reduce((sum, r) => sum + Math.min(5, Math.max(0, Number(r.rating) || 0)), 0) / count) * 10) / 10
    : 0;
  await patchDoc(collection, id, { rating: average, reviewCount: count });
  return { rating: average, reviewCount: count };
}

/**
 * Notifies the business owner about a new review on their business or one of
 * their products. The owner is resolved from the business document (one
 * read); reviews by the owner themselves are skipped.
 */
async function notifyBusinessOwner({ businessId, productId, reviewId, authorId, authorName, rating }) {
  if (!businessId || !authorId) return;
  const business = await getBusiness(businessId).catch(() => null);
  if (!business) return;
  const ownerId = business.ownerId;
  if (!ownerId || ownerId === authorId) return;

  const stars = Math.min(5, Math.max(1, Number(rating) || 0));
  const businessName = String(business.name || '').trim();
  await createNotification({
    recipientId: ownerId,
    title: 'New review ⭐',
    message: `${String(authorName || 'A customer').slice(0, 40)} left a ${stars}-star review${
      businessName ? ` on ${businessName.slice(0, 60)}` : ''
    }.`,
    type: NOTIFICATION_TYPES.BUSINESS,
    related: {
      businessId,
      productId: productId || null,
      reviewId: reviewId || null,
    },
  }).catch(() => {});
}

export async function updateReview(id, data) {
  const before = await getById(COL, id);
  const updated = await patchDoc(COL, id, data);
  const productId = updated?.productId ?? before?.productId ?? null;
  const businessId = updated?.businessId ?? before?.businessId ?? null;
  await recomputeAggregates({ productId, businessId }).catch(() => {});
  return updated;
}
