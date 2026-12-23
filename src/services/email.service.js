'use strict';

const DEFAULT_TIMEOUT_MS = 10000;
const MAX_ATTEMPTS = 2;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function redact(value) {
  if (!value) return '';
  const s = String(value);
  if (s.length <= 8) return '[redacted]';
  return s.slice(0, 2) + '***' + s.slice(-2);
}

function isTransientStatus(status) {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function postJson(url, body, headers, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { ok: res.ok, status: res.status, json, text };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send transactional email via Brevo REST API.
 * Returns { ok: true } or { ok: false, code }.
 * Never throws provider secrets/details to callers.
 */
async function sendTransactionalEmail({ toEmail, toName, subject, htmlContent, textContent }) {
  const apiKey = process.env.BREVO_API_KEY;
  const senderEmail = process.env.BREVO_SENDER_EMAIL;
  const senderName = process.env.BREVO_SENDER_NAME || 'Cove';
  const timeoutMs = Number(process.env.BREVO_TIMEOUT_MS || DEFAULT_TIMEOUT_MS);

  if (!apiKey || !senderEmail) {
    return { ok: false, code: 'EMAIL_NOT_CONFIGURED' };
  }

  const payload = {
    sender: { name: senderName, email: senderEmail },
    to: [{ email: toEmail, ...(toName ? { name: toName } : {}) }],
    subject,
    htmlContent,
    textContent
  };

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const res = await postJson(
        'https://api.brevo.com/v3/smtp/email',
        payload,
        {
          'accept': 'application/json',
          'content-type': 'application/json',
          'api-key': apiKey
        },
        timeoutMs
      );

      if (res.ok) return { ok: true };

      // Do not retry client errors (except 429). Do not leak provider details.
      if (res.status === 401 || res.status === 403) {
        console.error('[email] Brevo auth/config error (status ' + res.status + ')');
        return { ok: false, code: 'EMAIL_PROVIDER_AUTH' };
      }
      if (res.status === 429) {
        if (attempt < MAX_ATTEMPTS) {
          await sleep(300 * attempt);
          continue; // 429 before send accepted is safe to retry
        }
        return { ok: false, code: 'EMAIL_PROVIDER_RATE_LIMIT' };
      }
      if (isTransientStatus(res.status) && attempt < MAX_ATTEMPTS) {
        await sleep(250 * attempt);
        continue;
      }
      console.error('[email] Brevo send failed (status ' + res.status + ')');
      return { ok: false, code: 'EMAIL_SEND_FAILED' };
    } catch (err) {
      // Timeout/network errors are ambiguous (email may or may not have been accepted).
      // Do NOT retry to avoid duplicate delivery.
      const name = err && err.name === 'AbortError' ? 'timeout' : 'network';
      console.error('[email] Brevo request ' + name + ' error');
      return { ok: false, code: 'EMAIL_PROVIDER_UNAVAILABLE' };
    }
  }

  return { ok: false, code: 'EMAIL_SEND_FAILED' };
}

module.exports = { sendTransactionalEmail };
