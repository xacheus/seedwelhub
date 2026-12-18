// Generates human-friendly business document identifiers and short unique codes.

function pad(number, length = 4) {
  return String(number).padStart(length, '0');
}

function randomSuffix() {
  return Math.random().toString(36).slice(2, 6).toUpperCase();
}

export function generateOrderNumber(sequence = 0) {
  const date = new Date();
  const yyyy = date.getFullYear();
  const mm = pad(date.getMonth() + 1, 2);
  const dd = pad(date.getDate(), 2);
  return `ORD-${yyyy}${mm}${dd}-${pad(sequence || Math.floor(Math.random() * 9999), 4)}`;
}

export function generateQuoteNumber(sequence = 0) {
  const date = new Date();
  return `QUO-${date.getFullYear()}${pad(date.getMonth() + 1, 2)}-${pad(
    sequence || Math.floor(Math.random() * 9999),
    4
  )}`;
}

export function generateInvoiceNumber(sequence = 0) {
  const date = new Date();
  return `INV-${date.getFullYear()}${pad(date.getMonth() + 1, 2)}-${pad(
    sequence || Math.floor(Math.random() * 9999),
    4
  )}`;
}

export function generateReceiptNumber(sequence = 0) {
  const date = new Date();
  return `RCP-${date.getFullYear()}${pad(date.getMonth() + 1, 2)}-${pad(
    sequence || Math.floor(Math.random() * 9999),
    4
  )}`;
}

// ---------------------------------------------------------------------------
// Seedwel Hub document numbers — `SH-RCP-000001` style.
//
// The canonical, gap-free sequence is allocated transactionally by
// documentNumberService.nextDocumentNumber(). This helper builds the string
// from an already-allocated sequence, and is also used as the offline/fallback
// path (where the sequence is derived from the clock so it stays unique and
// monotonic even if the counter document cannot be read).
// ---------------------------------------------------------------------------
export function formatDocumentNumber(prefix, sequence) {
  return `${prefix}-${pad(sequence, 6)}`;
}

export function fallbackSequence() {
  // Monotonic-ish, collision-resistant sequence for the rare case where the
  // transactional counter is unavailable. Uses the seconds-since-epoch tail so
  // the number still sorts chronologically.
  return Number(String(Math.floor(Date.now() / 1000)).slice(-6));
}

export function generateVerificationCode() {
  // A short, hard-to-guess public identifier used for documents/QR verification.
  const rnd =
    Math.random().toString(36).slice(2, 8) + randomSuffix() + Date.now().toString(36).slice(-4);
  return rnd.toUpperCase();
}

/**
 * Deterministic direct-conversation id.
 *
 * Two accounts always map to the same pair id, which is what prevents duplicate
 * marketplace threads. Passing a `contextId` (e.g. a product) scopes the thread
 * to that listing, so a buyer can ask about several products without every
 * enquiry collapsing into one unrelated conversation.
 *
 * Conversations created before product scoping keep their pair-only id; the
 * service still reuses those when the context matches, so nothing is orphaned.
 */
export function generateConversationId(userA, userB, contextId = '') {
  const pair = [userA, userB].sort().join('_');
  const scope = String(contextId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return scope ? `${pair}_${scope}` : pair;
}

export function generatePaymentReference() {
  return `PAY-${randomSuffix()}-${Math.floor(Math.random() * 9000 + 1000)}`;
}
