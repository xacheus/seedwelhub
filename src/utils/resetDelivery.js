// Password-reset delivery policy shared by the client and its unit checks.
// The code flow is primary; Firebase's link flow is only an emergency fallback
// when the server says the code path is unavailable or could not deliver it.

const RESET_LINK_FALLBACK_STATUSES = new Set([501, 502]);

/** True only for responses that may safely trigger the link fallback. */
export function isResetLinkFallbackStatus(status) {
  return RESET_LINK_FALLBACK_STATUSES.has(Number(status));
}

// j•••••@gmail.com style masking for the link-fallback confirmation message.
// Keep this client-side: the full address must not be rendered in the UI.
export function maskResetEmail(email) {
  const [local = '', domain = ''] = String(email || '').split('@');
  if (!local || !domain) return '••••••';
  const stars = '•'.repeat(Math.max(3, Math.min(6, local.length - 1)));
  return `${local.slice(0, 1)}${stars}@${domain}`;
}
