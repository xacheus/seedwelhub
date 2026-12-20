// POST /api/checkout
//
// Trusted order creation. The client sends the items it wants and its contact
// details; EVERY price, stock level, delivery fee and payment-method check is
// recomputed here from live Firestore documents (see server/checkoutService.js
// and src/utils/checkoutPolicy.js). Client totals are ignored.
//
// After the order exists this endpoint also creates the buyer/seller
// notifications (trusted dispatch) and, when Brevo is configured, sends the
// order-confirmation emails (see server/eventEmail.js — added in the email
// stage; loaded opportunistically so its absence never fails a checkout).
//
// Without Firebase Admin credentials the endpoint answers 501 and the client
// falls back to the legacy client-side flow (local development only).

import { getAdminAuth, getAdminDb, isAdminConfigured } from '../server/firebaseAdmin.js';
import { resolveCorsOrigin } from '../server/settings.js';
import { sendJson, verifyCaller, readJsonBody, applyCors } from '../server/apiUtils.js';
import {
  createTrustedOrder,
  notifyOrderPlaced,
  CheckoutError,
} from '../server/checkoutService.js';
import { createTrustedNotification, checkRateLimit, NotifyError } from '../server/notifyService.js';

export default async function handler(request, response) {
  applyCors(request, response, resolveCorsOrigin);
  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {});
    return;
  }
  if (request.method !== 'POST') {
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
    const body = await readJsonBody(request);
    const lines = Array.isArray(body.lines) ? body.lines : Array.isArray(body.items) ? body.items : [];
    const buyer = {
      buyerName: body.buyerName ?? body.buyer?.name ?? '',
      buyerPhone: body.buyerPhone ?? body.buyer?.phone ?? '',
      paymentMethod: body.paymentMethod ?? body.buyer?.paymentMethod ?? '',
      address: body.address ?? body.buyer?.address ?? '',
      note: body.note ?? body.buyer?.note ?? '',
    };

    await checkRateLimit(getAdminDb(), caller.uid, { bucket: 'checkout', maxPerHour: 60 });

    const adminDb = getAdminDb();
    const order = await createTrustedOrder({
      adminDb,
      buyerId: caller.uid,
      lines,
      buyer,
      extra: {
        fulfillment: body.fulfillment === 'delivery' ? 'delivery' : 'pickup',
        businessName: String(body.businessName || '').slice(0, 200),
      },
    });

    await notifyOrderPlaced(adminDb, order, {
      sendNotification: (payload) =>
        createTrustedNotification({
          adminDb,
          isServerInternal: true,
          payload,
        }),
    });

    // Opportunistic email stage: never fail the checkout if the mail module or
    // the Brevo credentials are unavailable.
    try {
      const emailModule = await import('../server/eventEmail.js');
      if (typeof emailModule.sendOrderEmails === 'function') {
        await emailModule.sendOrderEmails({ adminDb, order });
      }
    } catch {
      /* email stage not present / Brevo not configured — in-app is primary */
    }

    sendJson(response, 201, { ok: true, order });
  } catch (error) {
    if (error instanceof CheckoutError || error instanceof NotifyError) {
      const status = error.code === 'rate-limited' ? 429 : 409;
      sendJson(response, status, { ok: false, error: error.code, message: error.message });
      return;
    }
    console.error('[checkout] unexpected failure:', error?.code || error?.name || 'unknown');
    sendJson(response, 500, { ok: false, error: 'server-error', message: 'Could not place the order. Please try again.' });
  }
}
