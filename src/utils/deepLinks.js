import { APP_ORIGIN } from './constants.js';
import { authActionRouteFor } from './passwordReset.js';

const PRODUCTION_HOST = new URL(APP_ORIGIN).hostname;
const LEGACY_PRODUCTION_HOST = 'seedwelhub.com';
const CUSTOM_SCHEMES = new Set(['seedwelhub:', 'seedhub:']);

// Convert only links owned by this app into an internal SPA route. Custom
// schemes use their first path segment as a route; HTTPS links use the path
// directly. External URLs and malformed values are ignored by the caller.
export function routeFromAppUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  try {
    const url = new URL(rawUrl);
    const isCustomLink = CUSTOM_SCHEMES.has(url.protocol);
    const isProductionLink = url.protocol === 'https:' &&
      (url.hostname === PRODUCTION_HOST || url.hostname === LEGACY_PRODUCTION_HOST);
    if (!isCustomLink && !isProductionLink) return null;

    let route;
    if (isCustomLink && url.hostname) {
      route = `/${url.hostname}${url.pathname === '/' ? '' : url.pathname}`;
    } else {
      route = url.pathname.startsWith('/') ? url.pathname : `/${url.pathname}`;
    }
    route += `${url.search}${url.hash}`;
    if (!route.startsWith('/') || route.startsWith('//')) return null;

    // A link from an account email (a password reset, or a verification) can
    // point at any path of the site. It always opens the screen that redeems
    // the code, wherever the link was aimed — including when a mail hands it
    // to the Android app. Which screen that is, `authActionRouteFor` decides;
    // it answers '' for every other link.
    if (authActionRouteFor(url.search)) return authActionRouteFor(url.search);

    return route;
  } catch {
    return null;
  }
}
