// Brevo (formerly Sendinblue) transactional email client.
//
// Server-only. The Brevo API key must live in the deployment's encrypted
// environment (Vercel → Settings → Environment Variables) and must never be
// imported into `src/` — this module is reached exclusively from `/api/*`.
//
// The HTTP call is injected so the payload can be unit-tested without a
// network round-trip or a real API key.

export const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

export class EmailDeliveryError extends Error {
  constructor(message, { status = 0, code = 'delivery-failed' } = {}) {
    super(message);
    this.name = 'EmailDeliveryError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Read the Brevo settings from the environment.
 * Only public identity values are returned alongside the secret key; callers
 * must never serialise this object into a response or a log.
 */
export function brevoConfigFromEnv(env = process.env) {
  return {
    apiKey: env.BREVO_API_KEY || '',
    senderEmail: env.BREVO_SENDER_EMAIL || '',
    senderName: env.BREVO_SENDER_NAME || 'Seedwel Hub',
    replyTo: env.BREVO_REPLY_TO || '',
  };
}

export function isBrevoConfigured(config = {}) {
  return Boolean(config.apiKey && config.senderEmail);
}

/**
 * Send one transactional email through Brevo.
 *
 * The API key travels in the `api-key` header only — never in the URL, the
 * body, or an error message.
 *
 * @returns {Promise<{ messageId: string|null }>}
 */
export async function sendTransactionalEmail({
  config,
  to,
  subject,
  htmlContent,
  textContent,
  fetchImpl = globalThis.fetch,
}) {
  if (!isBrevoConfigured(config)) {
    throw new EmailDeliveryError('Brevo is not configured.', { code: 'not-configured' });
  }
  if (!to || typeof to !== 'string' || !to.includes('@')) {
    throw new EmailDeliveryError('A recipient email address is required.', {
      code: 'invalid-recipient',
    });
  }
  if (typeof fetchImpl !== 'function') {
    throw new EmailDeliveryError('No fetch implementation available.', {
      code: 'not-configured',
    });
  }

  const payload = {
    sender: { email: config.senderEmail, name: config.senderName || 'Seedwel Hub' },
    to: [{ email: to }],
    subject,
    htmlContent,
    textContent,
  };
  if (config.replyTo) payload.replyTo = { email: config.replyTo };

  let response;
  try {
    response = await fetchImpl(BREVO_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key': config.apiKey,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(payload),
      // Hard cap: a hung Brevo request must never exhaust the serverless
      // function's budget and turn into a 504 for the user. Aborts surface as
      // the retryable 'unreachable' code below.
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    // Network failure: surface a retryable code, never the underlying error
    // (it can contain the request URL/headers).
    throw new EmailDeliveryError('Could not reach the email provider.', {
      code: 'unreachable',
    });
  }

  if (!response.ok) {
    // Read a bounded amount of the provider's explanation for the server log.
    let detail = '';
    try {
      detail = (await response.text()).slice(0, 300);
    } catch {
      detail = '';
    }
    throw new EmailDeliveryError(
      `Brevo rejected the message (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
      { status: response.status, code: response.status === 429 ? 'rate-limited' : 'rejected' }
    );
  }

  let messageId = null;
  try {
    const json = await response.json();
    messageId = json?.messageId ?? json?.messageIds?.[0] ?? null;
  } catch {
    messageId = null;
  }
  return { messageId };
}
