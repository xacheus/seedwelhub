// GET /api/admin-access
// Server-side authorization check for protected administrator routes. The
// caller's Firebase ID token is verified (including revocation) and the role is
// fetched from Firestore using the Admin SDK; client-provided roles are ignored.
import { getAdminAuth, getAdminDb, isAdminConfigured } from '../server/firebaseAdmin.js';
import { sendJson, verifyCaller, applyCors } from '../server/apiUtils.js';
import { resolveCorsOrigin } from '../server/settings.js';

export default async function handler(request, response) {
  applyCors(request, response, resolveCorsOrigin);
  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {});
    return;
  }
  response.setHeader('Cache-Control', 'no-store');
  if (request.method !== 'GET') {
    sendJson(response, 405, { ok: false, error: 'method-not-allowed' });
    return;
  }
  if (!isAdminConfigured()) {
    sendJson(response, 503, { ok: false, error: 'authorization-service-unavailable' });
    return;
  }
  const caller = await verifyCaller(request, getAdminAuth);
  if (!caller) {
    sendJson(response, 401, { ok: false, error: 'unauthenticated' });
    return;
  }
  try {
    const profile = await getAdminDb().collection('users').doc(caller.uid).get();
    if (!profile.exists || profile.data()?.role !== 'admin') {
      sendJson(response, 403, { ok: false, error: 'access-denied' });
      return;
    }
    sendJson(response, 200, { ok: true, uid: caller.uid });
  } catch {
    sendJson(response, 503, { ok: false, error: 'authorization-service-unavailable' });
  }
}
