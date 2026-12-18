// Server-side settings shared by the email endpoints.
//
// Pure functions over `process.env` so they can be exercised without a
// deployment or real secrets.

export const DEFAULT_CONTINUE_URL = 'https://seedwelhub.vercel.app/verify-email';

// The Android (Capacitor) build serves the SPA from https://localhost, so its
// fetch to the API is cross-origin and needs an explicit allow-list entry.
const ALWAYS_ALLOWED_ORIGINS = ['https://localhost', 'capacitor://localhost'];

/**
 * Resolve the Firebase continuation URL (where the verification link lands
 * after the action code is consumed). Must be an HTTPS origin that is listed in
 * Firebase Authentication → Settings → Authorized domains.
 */
export function continueUrlFromEnv(env = process.env) {
  const candidate = env.VERIFICATION_CONTINUE_URL || DEFAULT_CONTINUE_URL;
  try {
    const url = new URL(candidate);
    if (url.protocol === 'https:') return url.toString();
  } catch {
    /* fall through to the canonical URL */
  }
  return DEFAULT_CONTINUE_URL;
}

export function allowedOriginsFromEnv(env = process.env) {
  const configured = String(env.APP_ALLOWED_ORIGINS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return [...new Set([...ALWAYS_ALLOWED_ORIGINS, ...configured])];
}

/**
 * Return the CORS `Access-Control-Allow-Origin` value for a request, or null
 * when the origin is not allowed. Same-origin browser requests send an Origin
 * too, so the deployed site origin must be listed (APP_ALLOWED_ORIGINS).
 */
export function resolveCorsOrigin(origin, env = process.env) {
  if (!origin) return null;
  return allowedOriginsFromEnv(env).includes(origin) ? origin : null;
}
