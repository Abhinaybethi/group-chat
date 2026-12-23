'use strict';
const crypto = require('node:crypto');
const { sendTransactionalEmail } = require('./email.service');

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
}

function getPublicBaseUrl() {
  const raw = String(process.env.APP_PUBLIC_URL || 'http://localhost:3000').trim();
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  // In production, require https.
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') return null;
  url.hash = '';
  url.search = '';
  return url.origin;
}

function resetEnabled() {
  const v = String(process.env.PASSWORD_RESET_ENABLED || 'false').toLowerCase();
  return v === 'true' || v === '1' || v === 'yes';
}

function expiryMinutes() {
  const n = Number(process.env.PASSWORD_RESET_EXPIRY_MINUTES || 15);
  if (!Number.isFinite(n) || n < 5 || n > 120) return 15;
  return Math.floor(n);
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildResetEmail({ name, resetUrl, minutes }) {
  const safeName = escapeHtml(name || 'there');
  const safeResetUrl = escapeHtml(resetUrl);
  const subject = 'Reset your Cove password';
  const textName = String(name || 'there').replace(/[\r\n<>]/g, '').trim() || 'there';
  const textContent = [
    `Hi ${textName},`,
    '',
    'We received a request to reset your Cove password.',
    `Reset your password: ${resetUrl}`,
    '',
    `This link expires in ${minutes} minutes and can be used only once.`,
    'If you did not request this, you can ignore this email. Your password will not change.',
    '',
    'Cove'
  ].join('\n');

  const htmlContent = `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Reset your Cove password</title></head>
<body style="margin:0;padding:0;background:#0D171E;font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#EDF5F6;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0D171E;padding:24px 12px;">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#14232B;border:1px solid #20343E;border-radius:16px;overflow:hidden;">
        <tr><td style="padding:28px 28px 10px 28px;">
          <div style="font-size:28px;font-weight:700;color:#16B99A;letter-spacing:-0.5px;">Cove</div>
          <p style="margin:14px 0 0 0;font-size:12px;letter-spacing:1px;color:#9EB3BE;text-transform:uppercase;">Password reset</p>
        </td></tr>
        <tr><td style="padding:8px 28px 8px 28px;">
          <h1 style="margin:0 0 12px 0;font-size:24px;line-height:1.3;color:#EDF5F6;">Reset your password</h1>
          <p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#9EB3BE;">Hi ${safeName}, we received a request to reset your Cove password.</p>
          <p style="margin:0 0 22px 0;">
            <a href="${safeResetUrl}" style="display:inline-block;background:#16B99A;color:#06251d;text-decoration:none;font-weight:700;font-size:15px;padding:13px 22px;border-radius:10px;">Reset password</a>
          </p>
          <p style="margin:0 0 10px 0;font-size:13px;line-height:1.6;color:#9EB3BE;">This link expires in <strong style="color:#EDF5F6;">${minutes} minutes</strong> and can be used only once.</p>
          <p style="margin:0 0 10px 0;font-size:13px;line-height:1.6;color:#9EB3BE;">If you did not request this, you can safely ignore this email. Your password will not change.</p>
          <p style="margin:0 0 8px 0;font-size:12px;line-height:1.6;color:#7f97a3;word-break:break-word;">If the button does not work, copy and paste this link into your browser:<br><span style="color:#9EB3BE;">${safeResetUrl}</span></p>
        </td></tr>
        <tr><td style="padding:18px 28px 28px 28px;border-top:1px solid #20343E;">
          <p style="margin:0;font-size:12px;line-height:1.6;color:#7f97a3;">Security notice: Cove will never ask for your password by email.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;

  return { subject, textContent, htmlContent };
}

async function requestPasswordReset(store, emailInput, deps = {}) {
  const email = normalizeEmail(emailInput);
  if (!isValidEmail(email)) {
    return { ok: true, generic: true }; // still generic to avoid enumeration by shape? route validates first
  }
  if (!resetEnabled()) {
    return { ok: false, code: 'RESET_DISABLED' };
  }
  const baseUrl = getPublicBaseUrl();
  if (!baseUrl) {
    return { ok: false, code: 'RESET_MISCONFIGURED' };
  }

  const user = store.findUser('email', email);
  // Opportunistic cleanup (bounded).
  try { store.cleanupPasswordResetRequests(); } catch {}

  if (!user) {
    // Generic success, no email.
    return { ok: true, generic: true };
  }

  const minutes = expiryMinutes();
  const token = crypto.randomBytes(32).toString('base64url');
  const tokenHash = sha256(token);
  const expiresAt = Date.now() + minutes * 60 * 1000;
  store.createPasswordResetRequest(user.id, tokenHash, expiresAt);

  const resetUrl = baseUrl + '/reset-password?token=' + encodeURIComponent(token);
  const mail = buildResetEmail({ name: user.full_name || user.fullName, resetUrl, minutes });
  const send = (deps.sendTransactionalEmail || sendTransactionalEmail);

  const result = await send({
    toEmail: user.email,
    toName: user.full_name || user.fullName || '',
    subject: mail.subject,
    htmlContent: mail.htmlContent,
    textContent: mail.textContent
  });

  if (!result.ok) {
    // Do not reveal whether account exists. Log only code.
    console.error('[password-reset] email send failed code=' + (result.code || 'unknown'));
    // Generic response still; but caller can choose to return 200 generic.
    return { ok: true, generic: true, deliveryFailed: true };
  }

  return { ok: true, generic: true };
}

function validateResetToken(store, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 200) {
    return { ok: false, code: 'INVALID_TOKEN' };
  }
  const tokenHash = sha256(token);
  const row = store.getPasswordResetByHash(tokenHash);
  if (!row) return { ok: false, code: 'INVALID_TOKEN' };
  if (row.usedAt) return { ok: false, code: 'TOKEN_USED' };
  if (row.revokedAt) return { ok: false, code: 'TOKEN_REVOKED' };
  if (row.expiresAt <= Date.now()) return { ok: false, code: 'TOKEN_EXPIRED' };
  return { ok: true, row, tokenHash };
}

async function resetPassword(store, token, newPassword, deps = {}) {
  const checked = validateResetToken(store, token);
  if (!checked.ok) return checked;

  const hashPassword = deps.hashPassword;
  if (typeof hashPassword !== 'function') throw new Error('hashPassword required');

  const passwordHash = await hashPassword(newPassword);
  // Atomic: consume token + update password + revoke sessions + revoke other reset tokens.
  const ok = store.completePasswordReset({ resetId: checked.row.id, userId: checked.row.userId, passwordHash, now: Date.now() });
  if (!ok) {
    return { ok: false, code: 'INVALID_TOKEN' };
  }
  return { ok: true, userId: checked.row.userId };
}

module.exports = {
  requestPasswordReset,
  validateResetToken,
  resetPassword,
  resetEnabled,
  getPublicBaseUrl,
  buildResetEmail,
  sha256,
  normalizeEmail,
  isValidEmail
};
