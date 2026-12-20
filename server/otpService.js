// Server-side six-digit email OTP (one-time password) service.
//
// Firebase Authentication stays the account authority; this module owns the
// verification codes that are delivered by Brevo instead of Firebase action
// links. Codes are:
//   - generated with crypto.randomInt (CSPRNG),
//   - stored only as an HMAC-SHA256 hash (per-code salt, server secret),
//   - short-lived (10 minutes), single-use, attempt-capped, and
//   - invalidated whenever a newer code is issued.
//
// Storage goes through a small injectable store interface so the whole policy
// is unit-testable without Firestore. The Firestore adapter deliberately uses
// only single-field `uid` equality queries (sorted in JS) so no composite
// index is required for deployment.
//
// The plaintext code is returned ONLY from issue() so the API handler can hand
// it to the email composer. It must never be logged or stored.

import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const OTP_LENGTH = 6;
export const OTP_EXPIRY_MS = 10 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_MAX_PER_WINDOW = 5;
export const OTP_RATE_WINDOW_MS = 15 * 60 * 1000;

export class OtpError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = 'OtpError';
    this.code = code;
    Object.assign(this, details);
  }
}

export function generateOtpCode() {
  return String(randomInt(0, 10 ** OTP_LENGTH)).padStart(OTP_LENGTH, '0');
}

// HMAC secret. Prefers an explicit EMAIL_OTP_SECRET; otherwise derives a
// stable secret from other server-only material so nothing new is required to
// deploy. All inputs are server-side env values — never sent to the client.
export function otpSecretFromEnv(env = process.env) {
  const explicit = env.EMAIL_OTP_SECRET || env.OTP_HMAC_SECRET;
  if (explicit) return String(explicit);
  const basis =
    env.FIREBASE_SERVICE_ACCOUNT_JSON ||
    env.FIREBASE_PRIVATE_KEY ||
    env.BREVO_API_KEY ||
    'dev-only-otp-secret';
  return createHmac('sha256', 'seedwel-email-otp').update(String(basis)).digest('hex');
}

export function hashOtpCode({ code, salt, secret }) {
  return createHmac('sha256', String(secret)).update(`${salt}:${code}`).digest('hex');
}

// j•••••@gmail.com — enough for the user to recognise their address without
// disclosing the full mailbox to shoulder-surfers or screenshots.
export function maskEmail(email) {
  const [local = '', domain = ''] = String(email || '').split('@');
  if (!local || !domain) return '••••••';
  const stars = '•'.repeat(Math.max(3, Math.min(6, local.length - 1)));
  return `${local.slice(0, 1)}${stars}@${domain}`;
}

function safeEqualHex(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

// ---------------------------------------------------------------------------
// Store adapters. Interface:
//   insert(doc) -> id
//   listForUid(uid) -> docs sorted newest-first
//   invalidateOthers(uid, keepId) -> void
//   finalizeAttempt({ id, matches, now, maxAttempts }) -> outcome object
// ---------------------------------------------------------------------------

// In-memory store (tests / local experiments). Mutations are synchronous, which
// gives the same atomicity guarantee the Firestore transaction provides.
export function createMemoryOtpStore() {
  const docs = new Map();
  let seq = 0;
  return {
    async insert(doc) {
      seq += 1;
      const id = `otp_${String(seq).padStart(4, '0')}`;
      docs.set(id, { ...doc, id });
      return id;
    },
    async listForUid(uid) {
      return [...docs.values()]
        .filter((d) => d.uid === uid)
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
    },
    async invalidateOthers(uid, keepId) {
      for (const doc of docs.values()) {
        if (doc.uid === uid && doc.id !== keepId && !doc.invalidated && doc.consumedAtMs == null) {
          doc.invalidated = true;
        }
      }
    },
    async finalizeAttempt({ id, matches, now, maxAttempts }) {
      const doc = docs.get(id);
      if (!doc || doc.invalidated || doc.consumedAtMs != null) return { outcome: 'gone' };
      if (now >= doc.expiresAtMs) {
        doc.invalidated = true;
        return { outcome: 'expired' };
      }
      if (matches) {
        doc.consumedAtMs = now;
        return { outcome: 'consumed' };
      }
      doc.attempts += 1;
      if (doc.attempts >= maxAttempts) {
        doc.invalidated = true;
        return { outcome: 'exhausted' };
      }
      return { outcome: 'rejected', attemptsLeft: maxAttempts - doc.attempts };
    },
  };
}

// Firestore (Admin SDK) adapter. Numeric epoch-ms fields keep sorting and
// expiry checks trivial and index-free.
export function createFirestoreOtpStore(db, { collection = 'emailOtps' } = {}) {
  const col = () => db.collection(collection);
  return {
    async insert(doc) {
      const ref = await col().add(doc);
      return ref.id;
    },
    async listForUid(uid) {
      const snap = await col().where('uid', '==', uid).limit(20).get();
      return snap.docs
        .map((d) => ({ ...d.data(), id: d.id }))
        .sort((a, b) => (b.createdAtMs || 0) - (a.createdAtMs || 0));
    },
    async invalidateOthers(uid, keepId) {
      const stale = (await this.listForUid(uid)).filter(
        (d) => d.id !== keepId && !d.invalidated && d.consumedAtMs == null
      );
      if (!stale.length) return;
      const batch = db.batch();
      for (const doc of stale) batch.update(col().doc(doc.id), { invalidated: true });
      await batch.commit();
    },
    // Atomic validate-and-consume: one transaction decides the outcome, so a
    // code can never be consumed twice and concurrent duplicate submissions
    // cannot both succeed.
    async finalizeAttempt({ id, matches, now, maxAttempts }) {
      return db.runTransaction(async (tx) => {
        const ref = col().doc(id);
        const snap = await tx.get(ref);
        if (!snap.exists) return { outcome: 'gone' };
        const doc = snap.data();
        if (doc.invalidated || doc.consumedAtMs != null) return { outcome: 'gone' };
        if (now >= doc.expiresAtMs) {
          tx.update(ref, { invalidated: true });
          return { outcome: 'expired' };
        }
        if (matches) {
          tx.update(ref, { consumedAtMs: now });
          return { outcome: 'consumed' };
        }
        const attempts = (doc.attempts || 0) + 1;
        if (attempts >= maxAttempts) {
          tx.update(ref, { attempts, invalidated: true });
          return { outcome: 'exhausted' };
        }
        tx.update(ref, { attempts });
        return { outcome: 'rejected', attemptsLeft: maxAttempts - attempts };
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

/**
 * @param {{ store: object, secret: string, now?: () => number }} deps
 */
export function createOtpService({ store, secret, now = () => Date.now() }) {
  if (!store || !secret) throw new Error('store and secret are required.');

  /** Issues a fresh code and invalidates every previous one for the account. */
  async function issue({ uid, email }) {
    const ts = now();
    const list = await store.listForUid(uid);
    const latest = list[0];
    if (latest && ts - latest.createdAtMs < OTP_RESEND_COOLDOWN_MS) {
      throw new OtpError('cooldown', {
        retryIn: Math.ceil((OTP_RESEND_COOLDOWN_MS - (ts - latest.createdAtMs)) / 1000),
      });
    }
    const windowStart = ts - OTP_RATE_WINDOW_MS;
    const recent = list.filter((d) => d.createdAtMs > windowStart);
    if (recent.length >= OTP_MAX_PER_WINDOW) {
      const oldest = Math.min(...recent.map((d) => d.createdAtMs));
      throw new OtpError('rate-limited', {
        retryIn: Math.ceil((oldest + OTP_RATE_WINDOW_MS - ts) / 1000),
      });
    }

    const code = generateOtpCode();
    const salt = randomBytes(16).toString('hex');
    const codeHash = hashOtpCode({ code, salt, secret });
    const expiresAtMs = ts + OTP_EXPIRY_MS;
    const id = await store.insert({
      uid,
      email: String(email || '').toLowerCase(),
      salt,
      codeHash,
      createdAtMs: ts,
      expiresAtMs,
      attempts: 0,
      maxAttempts: OTP_MAX_ATTEMPTS,
      invalidated: false,
      consumedAtMs: null,
    });
    await store.invalidateOthers(uid, id);
    return {
      code,
      expiresAtMs,
      expiresInMinutes: Math.round(OTP_EXPIRY_MS / 60000),
    };
  }

  /** Validates and consumes a code. Throws OtpError on every failure mode. */
  async function verify({ uid, code }) {
    const ts = now();
    const str = String(code ?? '').trim();
    if (!new RegExp(`^\\d{${OTP_LENGTH}}$`).test(str)) {
      throw new OtpError('invalid-format');
    }
    const list = await store.listForUid(uid);
    if (!list.length) throw new OtpError('no-active-code');

    // Which stored code did the user type? Each doc has its own salt, so the
    // hash identifies the exact code: stale codes fail cleanly and never burn
    // the active code's attempt budget, while blind guesses do.
    const matched = list.find((d) =>
      safeEqualHex(hashOtpCode({ code: str, salt: d.salt, secret }), d.codeHash)
    );
    if (matched) {
      if (matched.consumedAtMs != null || matched.invalidated) {
        throw new OtpError('no-active-code');
      }
      if (ts >= matched.expiresAtMs) {
        throw new OtpError('code-expired');
      }
      const result = await store.finalizeAttempt({
        id: matched.id,
        matches: true,
        now: ts,
        maxAttempts: matched.maxAttempts ?? OTP_MAX_ATTEMPTS,
      });
      if (result.outcome === 'consumed') return { ok: true };
      // Lost a concurrent race for the same code.
      throw new OtpError('no-active-code');
    }

    const active = list.find((d) => !d.invalidated && d.consumedAtMs == null);
    if (!active) throw new OtpError('no-active-code');
    const result = await store.finalizeAttempt({
      id: active.id,
      matches: false,
      now: ts,
      maxAttempts: active.maxAttempts ?? OTP_MAX_ATTEMPTS,
    });
    if (result.outcome === 'exhausted') throw new OtpError('too-many-attempts');
    if (result.outcome === 'gone') throw new OtpError('no-active-code');
    if (result.outcome === 'expired') throw new OtpError('code-expired');
    throw new OtpError('invalid-code', { attemptsLeft: result.attemptsLeft ?? 0 });
  }

  return { issue, verify };
}

/**
 * Applies the successful verification to the account. Firebase Authentication
 * is updated FIRST (it is the source of truth for `emailVerified`); the
 * Firestore profile mirror is best-effort because AuthContext re-syncs it from
 * Firebase on the next token refresh.
 */
export async function finalizeVerification({
  uid,
  adminAuth,
  db,
  now = Date.now(),
}) {
  await adminAuth.updateUser(uid, { emailVerified: true });
  try {
    await db
      .collection('users')
      .doc(uid)
      .set({ emailVerified: true, emailVerifiedAtMs: now }, { merge: true });
  } catch {
    // Mirror-only failure: Firebase already reports the account verified and
    // the client-side sync will repair the profile document.
  }
  return { emailVerified: true };
}
