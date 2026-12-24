// Brevo transactional email template: password-reset OTP code.
// Pure functions — no Firebase, no network. Output is the exact
// { subject, htmlContent, textContent } object sendTransactionalEmail expects.
//
// Like the verification template this mail NEVER carries a Firebase action
// link: the user copies a six-digit code from the mail into the app and then
// chooses a new password. The only clickable destinations are the public site
// (branding) and a support mailto.

const SITE_URL = 'https://seedwelhub.vercel.app';
const LOGO_URL = 'https://seedwelhub.vercel.app/Reallogo.png';
const SUPPORT_EMAIL = 'admin@xacheus.com';

export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function plainName(displayName, email) {
  const name = String(displayName ?? '').trim();
  return name || String(email ?? '').trim() || 'there';
}

const CODE_PATTERN = /^\d{6}$/;

/**
 * Builds the password-reset-code email.
 *
 * @param {object} params
 * @param {string} params.code        the six-digit OTP (goes in the mail only)
 * @param {string} [params.name]      display name for the greeting
 * @param {string} [params.email]     destination address (shown in the mail)
 * @param {number} [params.expiresInMinutes]
 * @returns {{ subject: string, htmlContent: string, textContent: string }}
 */
export function buildResetOtpEmail({
  name,
  email,
  code,
  expiresInMinutes = 10,
}) {
  const otp = String(code ?? '');
  if (!CODE_PATTERN.test(otp)) {
    throw new Error('buildResetOtpEmail requires a six-digit code.');
  }
  const minutes = Math.max(1, Math.round(Number(expiresInMinutes) || 10));
  const safeName = escapeHtml(plainName(name, email));
  const safeEmail = escapeHtml(email ?? '');
  const subject = 'Reset your Seedwel Hub password';

  const htmlContent = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width">
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:24px;background:#f6f8fb;font-family:Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#18212f;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-top:4px solid #22a53d;border-radius:8px;">
      <tr>
        <td style="padding:28px 32px 12px;">
          <img src="${LOGO_URL}" alt="Seedwel Hub" width="128" style="height:auto;display:block;">
          <p style="margin:10px 0 0;font-size:12px;letter-spacing:0.22em;color:#64748b;">Buy. Sell. Manage. Grow.</p>
        </td>
      </tr>
      <tr>
        <td style="padding:8px 32px 0;">
          <h1 style="margin:0 0 6px;font-size:22px;line-height:1.3;color:#101f36;">Your password reset code</h1>
          <p style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#475569;">
            Hello ${safeName}, we received a request to reset the password for your
            Seedwel Hub account. To continue, please enter the code below in the app.
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:0 32px 8px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef7ee;border:1px solid #cfe8cf;border-radius:6px;">
            <tr>
              <td align="center" style="padding:22px 16px 8px;">
                <p style="margin:0 0 8px;font-size:12px;letter-spacing:0.18em;color:#178a30;">RESET CODE</p>
                <p style="margin:0 0 14px;font-family:'Segoe UI Mono',Consolas,'Courier New',monospace;font-size:38px;letter-spacing:14px;font-weight:700;color:#101f36;">${otp}</p>
              </td>
            </tr>
          </table>
          <p style="margin:14px 2px 0;font-size:13px;line-height:1.6;color:#475569;">
            Enter this code in the Seedwel Hub app to reset the password for
            <strong>${safeEmail}</strong>. The code expires in
            <strong>${minutes} minutes</strong> and can be used once.
          </p>
        </td>
      </tr>
      <tr>
        <td style="padding:16px 32px 8px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff8e8;border:1px solid #f2e2b3;border-radius:6px;">
            <tr>
              <td style="padding:14px 16px;font-size:13px;line-height:1.6;color:#6b4f12;">
                <strong>Keep this code private.</strong> Seedwel Hub staff will never ask
                for your reset code. If you did not request a password reset, you can
                ignore this email — your password will stay the same.
              </td>
            </tr>
          </table>
        </td>
      </tr>
      <tr>
        <td style="padding:16px 32px 26px;">
          <p style="margin:0 0 20px;font-size:13px;line-height:1.6;color:#475569;">
            Need help? Reply to this email or contact
            <a href="mailto:${SUPPORT_EMAIL}" style="color:#178a30;">${SUPPORT_EMAIL}</a>.
          </p>
          <div style="height:1px;background:#e2e8f0;margin:0 0 18px;"></div>
          <p style="margin:0;font-size:11px;line-height:1.7;color:#94a3b8;">
            Seedwel Hub &mdash; Buy. Sell. Manage. Grow.<br>
            <a href="${SITE_URL}" style="color:#64748b;">seedwelhub.vercel.app</a>
          </p>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textContent = [
    'Hello, we received a request to reset the password for your Seedwel Hub account.',
    'To continue, please enter the reset code below in the app and choose a new password.',
    '',
    `Reset code: ${otp}`,
    '',
    `The code expires in ${minutes} minutes and can be used once. If it expires you can request a new code in the app.`,
    'Keep this code private. Seedwel Hub staff will never ask for your reset code.',
    'If you did not request a password reset, you can ignore this email - your password will stay the same.',
    '',
    `Email address: ${email ?? ''}`,
    '',
    `Need help? Reply to this email or contact ${SUPPORT_EMAIL}.`,
    '',
    'Seedwel Hub - Buy. Sell. Manage. Grow.',
    SITE_URL,
  ].join('\n');

  return { subject, htmlContent, textContent };
}
