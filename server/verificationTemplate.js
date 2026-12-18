// Seedwel Hub verification email template.
//
// Pure functions, no network and no secrets: everything here can be rendered
// and asserted in the verification suite. The copy follows
// docs/email-branding.md (Seedwel green #22a53d, deep navy #101f36, light
// background #f6f8fb, Arial/Helvetica stack, single column, solid CTA button).
//
// Deliberate choices:
//  - no tracking pixel and no click-tracking wrapper around the action link,
//    because Brevo/prefetch scanners consuming the single-use code is a real
//    failure mode;
//  - the link is shown as text as well, so it still works if a client blocks
//    the button or rewrites anchors.

const LOGO_URL = 'https://seedwelhub.vercel.app/Reallogo.png';
const SITE_URL = 'https://seedwelhub.vercel.app';
const GREEN = '#22a53d';
const GREEN_DARK = '#178a30';
const NAVY = '#101f36';
const PAGE_BG = '#f6f8fb';

export function escapeHtml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function plainName(name, email) {
  const trimmed = String(name || '').trim();
  if (!trimmed) return 'there';
  return trimmed.split(/\s+/)[0].slice(0, 40);
}

/**
 * Build the branded verification email.
 *
 * @param {{ name?: string, email: string, link: string, expiresInHours?: number }} input
 * @returns {{ subject: string, htmlContent: string, textContent: string }}
 */
export function buildVerificationEmail({ name = '', email, link, expiresInHours = 24 }) {
  if (typeof link !== 'string' || !/^https:\/\//i.test(link)) {
    throw new Error('A HTTPS verification link is required.');
  }
  const greeting = plainName(name, email);
  const subject = 'Verify your Seedwel Hub email address';

  const htmlContent = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background:${PAGE_BG};">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${PAGE_BG};padding:24px 12px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;padding:32px;font-family:Arial,Helvetica,sans-serif;">
            <tr>
              <td align="center" style="padding-bottom:20px;">
                <img src="${LOGO_URL}" alt="Seedwel Hub" width="64" height="64" style="display:block;border:0;height:64px;width:64px;" />
                <div style="margin-top:10px;font-size:16px;font-weight:bold;color:${NAVY};letter-spacing:0.2px;">Seedwel Hub</div>
                <div style="margin-top:4px;font-size:12px;color:#5b6b82;">Buy. Sell. Manage. Grow.</div>
              </td>
            </tr>
            <tr>
              <td style="font-size:16px;line-height:1.6;color:${NAVY};">
                <p style="margin:0 0 14px;">Hi ${escapeHtml(greeting)},</p>
                <p style="margin:0 0 14px;">
                  Thanks for joining Seedwel Hub. Confirm that <strong>${escapeHtml(email)}</strong>
                  is your email address by clicking the button below.
                </p>
                <p style="margin:24px 0;text-align:center;">
                  <a href="${escapeHtml(link)}"
                     style="display:inline-block;background:${GREEN};color:#ffffff;text-decoration:none;font-weight:bold;font-size:16px;padding:14px 28px;border-radius:8px;">
                    Verify my email
                  </a>
                </p>
                <p style="margin:0 0 10px;font-size:14px;color:#334155;">
                  This link can only be used once and expires in ${Number(expiresInHours) || 24} hours.
                  If the button does not work, copy this address into your browser:
                </p>
                <p style="margin:0 0 18px;font-size:13px;line-height:1.5;word-break:break-all;color:${GREEN_DARK};">
                  ${escapeHtml(link)}
                </p>
                <p style="margin:0;font-size:14px;color:#334155;">
                  If you did not create a Seedwel Hub account, you can ignore this email —
                  no account will be activated with this address.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding-top:26px;border-top:1px solid #e6ebf2;margin-top:24px;">
                <p style="margin:0;font-size:12px;line-height:1.6;color:#5b6b82;">
                  Seedwel Hub · Buy. Sell. Manage. Grow.<br />
                  <a href="${SITE_URL}" style="color:${GREEN_DARK};text-decoration:none;">${SITE_URL}</a>
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  const textContent = [
    `Hi ${greeting},`,
    '',
    `Thanks for joining Seedwel Hub. Confirm that ${email} is your email address:`,
    link,
    '',
    `This link can only be used once and expires in ${Number(expiresInHours) || 24} hours.`,
    'If you did not create a Seedwel Hub account, you can ignore this email.',
    '',
    'Seedwel Hub · Buy. Sell. Manage. Grow.',
    SITE_URL,
  ].join('\n');

  return { subject, htmlContent, textContent };
}
