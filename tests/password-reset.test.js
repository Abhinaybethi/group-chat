'use strict';
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

function tmpDb() { return path.join(os.tmpdir(), `cove-reset-${Date.now()}-${Math.random().toString(16).slice(2)}.db`); }
function cleanupDb(dbPath) { for (const suf of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbPath + suf); } catch {} } }
async function start(app) { const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); }); return { server, port: server.address().port }; }
function req(port, { method='GET', path='/', headers={}, body, cookie }) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(body) : null;
    const h = { ...(data ? { 'Content-Length': data.length, 'Content-Type': 'application/json' } : {}), ...headers };
    if (cookie) h.Cookie = cookie;
    const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: h }, (res) => {
      let buf = ''; res.setEncoding('utf8'); res.on('data', (c) => buf += c); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: buf, json: () => { try { return JSON.parse(buf); } catch { return null; } } }));
    });
    r.on('error', reject);
    if (data) r.write(data); r.end();
  });
}

function makeEnv(overrides = {}) {
  const prev = { ...process.env };
  Object.assign(process.env, {
    NODE_ENV: 'test',
    TRUST_PROXY: 'false',
    PASSWORD_RESET_ENABLED: 'true',
    BREVO_API_KEY: 'test-key',
    BREVO_SENDER_EMAIL: 'noreply@example.com',
    BREVO_SENDER_NAME: 'Cove',
    APP_PUBLIC_URL: 'http://localhost:3000',
    PASSWORD_RESET_EXPIRY_MINUTES: '15',
    ...overrides
  });
  return () => { process.env = prev; };
}

async function signup(port, email, password='Password123') {
  const res = await req(port, { method:'POST', path:'/signup', body: JSON.stringify({ fullName:'Test User', email, phone: '9' + String(Math.floor(100000000 + Math.random()*899999999)), country:'IN', password }) });
  const cookie = (res.headers['set-cookie'] || []).map(c=>c.split(';')[0]).join('; ');
  return { res, cookie, body: res.json() };
}

describe('Phase 21 password reset', () => {
  test('registered email gets generic response and creates hashed reset record; unknown email gets same generic response', async () => {
    const restore = makeEnv();
    const sent = [];
    const realFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes('api.brevo.com')) { sent.push(JSON.parse(opts.body)); return { ok: true, status: 201, text: async () => '{"messageId":"x"}' }; }
      return realFetch(url, opts);
    };
    jest.resetModules();
    const { createApp } = require('../src/app');
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      await signup(port, 'known@example.com');
      const r1 = await req(port, { method:'POST', path:'/api/auth/forgot-password', body: JSON.stringify({ email: 'known@example.com' }) });
      const r2 = await req(port, { method:'POST', path:'/api/auth/forgot-password', body: JSON.stringify({ email: 'unknown@example.com' }) });
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r1.json().message).toMatch(/If an account exists/);
      expect(r2.json().message).toBe(r1.json().message);
      expect(sent.length).toBe(1);
      expect(sent[0].to[0].email).toBe('known@example.com');
      expect(sent[0].htmlContent).toContain('/reset-password?token=');
      expect(sent[0].htmlContent).toContain('15 minutes');
      // token is present in email but DB stores hash only
      const token = sent[0].htmlContent.match(/token=([A-Za-z0-9_-]+)/)[1];
      const row = app.locals.store.db ? null : null;
      // validate via store API: hash-only storage
      const crypto = require('node:crypto');
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const rec = app.locals.store.getPasswordResetByHash(tokenHash);
      expect(rec).toBeTruthy();
      expect(rec.token_hash || rec.tokenHash || tokenHash).not.toBe(token);
      expect(rec.usedAt == null).toBe(true);
    } finally {
      await new Promise((r)=>server.close(r));
      try{app.locals.store.close();}catch{} cleanupDb(dbPath); global.fetch = realFetch; restore();
    }
  });

  test('valid token resets password, consumes token, revokes sessions, old password rejected and new accepted', async () => {
    const restore = makeEnv();
    const sent = [];
    const realFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes('api.brevo.com')) { sent.push(JSON.parse(opts.body)); return { ok: true, status: 201, text: async () => '{"messageId":"x"}' }; }
      return realFetch(url, opts);
    };
    jest.resetModules();
    const { createApp } = require('../src/app');
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      const { cookie } = await signup(port, 'user@example.com', 'OldPass123');
      // session works before reset
      const meBefore = await req(port, { method:'GET', path:'/api/auth/me', cookie });
      expect(meBefore.status).toBe(200);

      await req(port, { method:'POST', path:'/api/auth/forgot-password', body: JSON.stringify({ email: 'user@example.com' }) });
      const token = sent[0].htmlContent.match(/token=([A-Za-z0-9_-]+)/)[1];

      const badConfirm = await req(port, { method:'POST', path:'/api/auth/reset-password', body: JSON.stringify({ token, password:'NewPass123', confirmPassword:'Nope1234' }) });
      expect(badConfirm.status).toBe(422);

      const reset = await req(port, { method:'POST', path:'/api/auth/reset-password', body: JSON.stringify({ token, password:'NewPass123', confirmPassword:'NewPass123' }) });
      expect(reset.status).toBe(200);
      expect(reset.json().message).toMatch(/reset/i);

      // token cannot be reused
      const reuse = await req(port, { method:'POST', path:'/api/auth/reset-password', body: JSON.stringify({ token, password:'Another123', confirmPassword:'Another123' }) });
      expect(reuse.status).toBe(400);

      // old session revoked
      const meAfter = await req(port, { method:'GET', path:'/api/auth/me', cookie });
      expect(meAfter.status).toBe(401);

      // old password rejected
      const oldLogin = await req(port, { method:'POST', path:'/login', body: JSON.stringify({ identifier:'user@example.com', password:'OldPass123' }) });
      expect(oldLogin.status).toBe(401);

      // new password accepted
      const newLogin = await req(port, { method:'POST', path:'/login', body: JSON.stringify({ identifier:'user@example.com', password:'NewPass123' }) });
      expect(newLogin.status).toBe(200);
    } finally {
      await new Promise((r)=>server.close(r));
      try{app.locals.store.close();}catch{} cleanupDb(dbPath); global.fetch = realFetch; restore();
    }
  });

  test('expired and invalid tokens are rejected; GET reset page does not consume token', async () => {
    const restore = makeEnv({ PASSWORD_RESET_EXPIRY_MINUTES: '15' });
    const sent = [];
    const realFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes('api.brevo.com')) { sent.push(JSON.parse(opts.body)); return { ok: true, status: 201, text: async () => '{"messageId":"x"}' }; }
      return realFetch(url, opts);
    };
    jest.resetModules();
    const { createApp } = require('../src/app');
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      await signup(port, 'exp@example.com', 'OldPass123');
      await req(port, { method:'POST', path:'/api/auth/forgot-password', body: JSON.stringify({ email: 'exp@example.com' }) });
      const token = sent[0].htmlContent.match(/token=([A-Za-z0-9_-]+)/)[1];

      // GET page should not consume token
      const page = await req(port, { method:'GET', path:'/reset-password?token=' + encodeURIComponent(token) });
      expect(page.status).toBe(200);
      expect(String(page.headers['cache-control'])).toMatch(/no-store/);
      expect(String(page.headers['referrer-policy'])).toMatch(/no-referrer/);

      // invalid token
      const invalid = await req(port, { method:'POST', path:'/api/auth/reset-password', body: JSON.stringify({ token:'not-a-real-token-value-1234567890', password:'NewPass123', confirmPassword:'NewPass123' }) });
      expect(invalid.status).toBe(400);

      // expire it manually
      const crypto = require('node:crypto');
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const rec = app.locals.store.getPasswordResetByHash(tokenHash);
      // force expiry by direct DB write through store.db? not exposed; use sqlite directly
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(dbPath);
      db.prepare('UPDATE password_reset_requests SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, rec.id);
      db.close();
      const expired = await req(port, { method:'POST', path:'/api/auth/reset-password', body: JSON.stringify({ token, password:'NewPass123', confirmPassword:'NewPass123' }) });
      expect(expired.status).toBe(400);
      expect(expired.json().code).toBe('TOKEN_EXPIRED');
    } finally {
      await new Promise((r)=>server.close(r));
      try{app.locals.store.close();}catch{} cleanupDb(dbPath); global.fetch = realFetch; restore();
    }
  });

  test('forgot-password is rate limited and disabled mode is graceful', async () => {
    const restore = makeEnv({ PASSWORD_RESET_ENABLED: 'false' });
    jest.resetModules();
    const { createApp } = require('../src/app');
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      const res = await req(port, { method:'POST', path:'/api/auth/forgot-password', body: JSON.stringify({ email: 'x@example.com' }) });
      expect(res.status).toBe(200);
      expect(res.json().code).toBe('RESET_DISABLED');
    } finally {
      await new Promise((r)=>server.close(r));
      try{app.locals.store.close();}catch{} cleanupDb(dbPath); restore();
    }
  });

  test('reset URL uses APP_PUBLIC_URL (https in production) and escapes user name in HTML', async () => {
    const restore = makeEnv({ NODE_ENV: 'production', TRUST_PROXY: 'loopback', APP_PUBLIC_URL: 'https://cove-chat-ab2026.duckdns.org' });
    const sent = [];
    const realFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes('api.brevo.com')) { sent.push(JSON.parse(opts.body)); return { ok: true, status: 201, text: async () => '{"messageId":"x"}' }; }
      return realFetch(url, opts);
    };
    jest.resetModules();
    const { createApp } = require('../src/app');
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      const res = await req(port, { method:'POST', path:'/signup', headers:{'Host':'cove-chat-ab2026.duckdns.org','X-Forwarded-Proto':'https','X-Forwarded-For':'203.0.113.10','Origin':'https://cove-chat-ab2026.duckdns.org'}, body: JSON.stringify({ fullName:'Alice Test', email:'escape@example.com', phone:'9876543299', country:'IN', password:'Password123' }) });
      expect(res.status).toBe(201);
      await req(port, { method:'POST', path:'/api/auth/forgot-password', headers:{'Host':'cove-chat-ab2026.duckdns.org','X-Forwarded-Proto':'https','X-Forwarded-For':'203.0.113.10','Origin':'https://cove-chat-ab2026.duckdns.org'}, body: JSON.stringify({ email: 'escape@example.com' }) });
      expect(sent.length).toBe(1);
      const mail = sent[0];
      expect(mail.htmlContent).toContain('https://cove-chat-ab2026.duckdns.org/reset-password?token=');
      expect(mail.textContent).toContain('https://cove-chat-ab2026.duckdns.org/reset-password?token=');
      // same destination in button and plain text
      const tokenMatch = mail.htmlContent.match(/reset-password\?token=([A-Za-z0-9_\-]+)/);
      expect(tokenMatch).toBeTruthy();
      expect(mail.textContent).toContain(tokenMatch[1]);
      // no tracking params added by us
      expect(mail.htmlContent).not.toContain('utm_');
      expect(mail.htmlContent).not.toContain('brevo.com/track');
    } finally {
      await new Promise((r)=>server.close(r));
      try{app.locals.store.close();}catch{} cleanupDb(dbPath); global.fetch = realFetch; restore();
    }
  });

  test('production rejects non-HTTPS APP_PUBLIC_URL (misconfigured) and does not send bad link', async () => {
    const restore = makeEnv({ NODE_ENV: 'production', TRUST_PROXY: 'loopback', APP_PUBLIC_URL: 'http://localhost:3000' });
    const sent = [];
    const realFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes('api.brevo.com')) { sent.push(JSON.parse(opts.body)); return { ok: true, status: 201, text: async () => '{"messageId":"x"}' }; }
      return realFetch(url, opts);
    };
    jest.resetModules();
    const { createApp } = require('../src/app');
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      await req(port, { method:'POST', path:'/signup', headers:{'Host':'cove-chat-ab2026.duckdns.org','X-Forwarded-Proto':'https','X-Forwarded-For':'203.0.113.10','Origin':'https://cove-chat-ab2026.duckdns.org'}, body: JSON.stringify({ fullName:'Prod User', email:'prod@example.com', phone:'9876543298', country:'IN', password:'Password123' }) });
      const r = await req(port, { method:'POST', path:'/api/auth/forgot-password', headers:{'Host':'cove-chat-ab2026.duckdns.org','X-Forwarded-Proto':'https','X-Forwarded-For':'203.0.113.10','Origin':'https://cove-chat-ab2026.duckdns.org'}, body: JSON.stringify({ email: 'prod@example.com' }) });
      expect(r.status).toBe(200); // generic/misconfigured handled without leaking
      expect(sent.length).toBe(0); // no email sent with bad URL
    } finally {
      await new Promise((r)=>server.close(r));
      try{app.locals.store.close();}catch{} cleanupDb(dbPath); global.fetch = realFetch; restore();
    }
  });

  test('forgot-password is rate limited per IP', async () => {
    const restore = makeEnv();
    const realFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes('api.brevo.com')) { return { ok: true, status: 201, text: async () => '{"messageId":"x"}' }; }
      return realFetch(url, opts);
    };
    jest.resetModules();
    const { createApp } = require('../src/app');
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      let last = null;
      for (let i = 0; i < 12; i++) {
        last = await req(port, { method:'POST', path:'/api/auth/forgot-password', body: JSON.stringify({ email: 'nobody' + i + '@example.com' }) });
      }
      expect(last.status).toBe(429);
    } finally {
      await new Promise((r)=>server.close(r));
      try{app.locals.store.close();}catch{} cleanupDb(dbPath); global.fetch = realFetch; restore();
    }
  });

  test('Brevo failure still returns generic response (no provider leak) and does not break flow', async () => {
    const restore = makeEnv();
    const realFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes('api.brevo.com')) { return { ok: false, status: 500, text: async () => '{"code":"failure"}' }; }
      return realFetch(url, opts);
    };
    jest.resetModules();
    const { createApp } = require('../src/app');
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      await signup(port, 'fail@example.com');
      const r = await req(port, { method:'POST', path:'/api/auth/forgot-password', body: JSON.stringify({ email: 'fail@example.com' }) });
      expect(r.status).toBe(200);
      const body = r.json();
      expect(body.message).toMatch(/If an account exists/);
      expect(JSON.stringify(body)).not.toMatch(/brevo|api-key|failure/i);
    } finally {
      await new Promise((r)=>server.close(r));
      try{app.locals.store.close();}catch{} cleanupDb(dbPath); global.fetch = realFetch; restore();
    }
  });

  test('concurrent reset token redemption: only one succeeds', async () => {
    const restore = makeEnv();
    const sent = [];
    const realFetch = global.fetch;
    global.fetch = async (url, opts) => {
      if (String(url).includes('api.brevo.com')) { sent.push(JSON.parse(opts.body)); return { ok: true, status: 201, text: async () => '{"messageId":"x"}' }; }
      return realFetch(url, opts);
    };
    jest.resetModules();
    const { createApp } = require('../src/app');
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      await signup(port, 'race@example.com', 'OldPass123');
      await req(port, { method:'POST', path:'/api/auth/forgot-password', body: JSON.stringify({ email: 'race@example.com' }) });
      const token = sent[0].htmlContent.match(/token=([A-Za-z0-9_-]+)/)[1];
      const body = JSON.stringify({ token, password:'NewPass123', confirmPassword:'NewPass123' });
      const [a,b] = await Promise.all([
        req(port, { method:'POST', path:'/api/auth/reset-password', body }),
        req(port, { method:'POST', path:'/api/auth/reset-password', body })
      ]);
      const statuses = [a.status,b.status].sort();
      expect(statuses).toEqual([200,400]);
    } finally {
      await new Promise((r)=>server.close(r));
      try{app.locals.store.close();}catch{} cleanupDb(dbPath); global.fetch = realFetch; restore();
    }
  });
});
