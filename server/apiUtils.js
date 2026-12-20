// Small shared helpers for the newer server endpoints (checkout, notify,
// payment-methods). The pre-existing endpoints keep their own inlined copies.

export function sendJson(response, status, body) {
  response.statusCode = status;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('Cache-Control', 'no-store');
  response.end(JSON.stringify(body));
}

export function readBearerToken(request) {
  const header = request.headers?.authorization || request.headers?.Authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(String(header));
  return match ? match[1].trim() : '';
}

export async function readJsonBody(request) {
  const body = request.body;
  if (!body) return {};
  if (typeof body === 'object') return body;
  try {
    return JSON.parse(body);
  } catch {
    return {};
  }
}

/**
 * Verify the caller's Firebase ID token.
 * @returns {Promise<{ uid, email, emailVerified, name }>} or null when invalid.
 */
export async function verifyCaller(request, getAdminAuth) {
  const token = readBearerToken(request);
  if (!token) return null;
  try {
    const decoded = await getAdminAuth().verifyIdToken(token, true);
    return {
      uid: decoded.uid,
      email: decoded.email || '',
      emailVerified: Boolean(decoded.email_verified),
      name: decoded.name || '',
    };
  } catch {
    return null;
  }
}

export function applyCors(request, response, resolveCorsOrigin) {
  const allowedOrigin = resolveCorsOrigin(request.headers?.origin);
  if (allowedOrigin) {
    response.setHeader('Access-Control-Allow-Origin', allowedOrigin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
}
