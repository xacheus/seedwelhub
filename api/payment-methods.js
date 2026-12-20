// GET /api/payment-methods
//
// Payment instruction disclosure, replacing direct client reads of the
// `paymentMethods` collection (whose rules now restrict reads to the owner and
// admins).
//
//   ?businessId=…            → NON-SENSITIVE summary for checkout:
//                              [{ id, type, label }] — no account numbers.
//   ?orderId=…               → FULL seller instructions + platform channels,
//                              only for the buyer of that order, the seller,
//                              or an admin.
//   ?invoiceId=…             → same, for the customer of that invoice.
//
// Platform payment channels are admin-managed (`paymentChannels` public
// metadata + `paymentChannelAccounts` private details, admin-only in rules).

import { getAdminAuth, getAdminDb, isAdminConfigured } from '../server/firebaseAdmin.js';
import { resolveCorsOrigin } from '../server/settings.js';
import { sendJson, verifyCaller, applyCors } from '../server/apiUtils.js';

function activeMethodsOf(snapshot) {
  return snapshot.docs
    .map((d) => ({ id: d.id, ...d.data() }))
    .filter((m) => m.isActive !== false);
}

function publicSummary(methods) {
  return methods.map((m) => ({ id: m.id, type: m.type || 'other', label: m.label || '' }));
}

async function isAdminUser(adminDb, uid) {
  const snap = await adminDb.collection('users').doc(uid).get();
  return snap.exists && snap.data().role === 'admin';
}

async function activePlatformChannels(adminDb, { includeAccounts = false } = {}) {
  const snap = await adminDb.collection('paymentChannels').where('isActive', '==', true).get();
  const channels = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (!includeAccounts) return channels;
  const withAccounts = [];
  for (const channel of channels) {
    const accountsSnap = await adminDb
      .collection('paymentChannelAccounts')
      .where('channelId', '==', channel.id)
      .get();
    const accounts = accountsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    withAccounts.push({ ...channel, accounts });
  }
  return withAccounts;
}

export default async function handler(request, response) {
  applyCors(request, response, resolveCorsOrigin);
  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {});
    return;
  }
  if (request.method !== 'GET') {
    sendJson(response, 405, { ok: false, error: 'method-not-allowed' });
    return;
  }
  if (!isAdminConfigured()) {
    sendJson(response, 501, { ok: false, configured: false });
    return;
  }

  const caller = await verifyCaller(request, getAdminAuth);
  if (!caller) {
    sendJson(response, 401, { ok: false, error: 'unauthenticated' });
    return;
  }

  try {
    const adminDb = getAdminDb();
    const url = new URL(request.url, 'https://localhost');
    const orderId = url.searchParams.get('orderId') || '';
    const invoiceId = url.searchParams.get('invoiceId') || '';
    const businessId = url.searchParams.get('businessId') || '';

    // ---- checkout summary: labels only, any signed-in user ----
    if (businessId && !orderId && !invoiceId) {
      const snap = await adminDb
        .collection('paymentMethods')
        .where('businessId', '==', businessId)
        .get();
      const summary = publicSummary(activeMethodsOf(snap));
      const channels = (await activePlatformChannels(adminDb)).map((c) => ({
        id: c.id,
        type: c.type || 'other',
        label: c.label || '',
      }));
      sendJson(response, 200, { ok: true, methods: summary, channels });
      return;
    }

    // ---- full instructions for a verified transaction ----
    let business = null;
    let allowed = false;
    if (orderId) {
      const snap = await adminDb.collection('orders').doc(orderId).get();
      const order = snap.exists ? snap.data() : null;
      if (order) {
        business = order.businessId || null;
        allowed =
          order.buyerId === caller.uid ||
          order.ownerId === caller.uid ||
          (business && (await isAdminUser(adminDb, caller.uid)));
        // The seller's own business ownership is checked below via methods' ownerId.
        if (!allowed && business) {
          const bSnap = await adminDb.collection('businesses').doc(business).get();
          allowed = bSnap.exists && bSnap.data().ownerId === caller.uid;
        }
        if (!allowed && (await isAdminUser(adminDb, caller.uid))) allowed = true;
      }
    } else if (invoiceId) {
      const snap = await adminDb.collection('invoices').doc(invoiceId).get();
      const invoice = snap.exists ? snap.data() : null;
      if (invoice) {
        business = invoice.businessId || null;
        const bSnap = business ? await adminDb.collection('businesses').doc(business).get() : null;
        allowed =
          invoice.customerId === caller.uid ||
          invoice.ownerId === caller.uid ||
          (bSnap?.exists && bSnap.data().ownerId === caller.uid) ||
          (await isAdminUser(adminDb, caller.uid));
      }
    }

    if (!allowed) {
      // Same answer for "missing" and "not yours" so ids cannot be probed.
      sendJson(response, 404, { ok: false, error: 'not-found' });
      return;
    }

    const methodsSnap = business
      ? await adminDb.collection('paymentMethods').where('businessId', '==', business).get()
      : { docs: [] };
    const methods = activeMethodsOf(methodsSnap);
    const channels = await activePlatformChannels(adminDb, { includeAccounts: true });
    sendJson(response, 200, { ok: true, methods, channels });
  } catch (error) {
    console.error('[payment-methods] unexpected failure:', error?.code || error?.name || 'unknown');
    sendJson(response, 500, { ok: false, error: 'server-error' });
  }
}
