'use strict';
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { createApp } = require('../src/app');

function tmpDb() {
  return path.join(os.tmpdir(), `cove-prodcompat-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
}
function cleanupDb(dbPath) {
  for (const suf of ['', '-wal', '-shm']) { try { fs.unlinkSync(dbPath + suf); } catch {} }
}
async function start(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;
  return { server, port, base: `http://127.0.0.1:${port}` };
}
function req(port, { method='GET', path='/', headers={}, body }) {
  return new Promise((resolve, reject) => {
    const data = body ? Buffer.from(body) : null;
    const r = http.request({ hostname: '127.0.0.1', port, path, method, headers: { ...(data ? { 'Content-Length': data.length } : {}), ...headers } }, (res) => {
      let buf = ''; res.setEncoding('utf8'); res.on('data', (c) => buf += c); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: buf }));
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}

describe('Phase 20E production compatibility', () => {
  test('trusted loopback proxy: HTTPS forwarded request accepted and secure cookie set', async () => {
    const prev = { ...process.env };
    process.env.NODE_ENV = 'production';
    process.env.TRUST_PROXY = 'loopback';
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      const res = await req(port, {
        method: 'POST',
        path: '/signup',
        headers: {
          'Content-Type': 'application/json',
          'Host': 'cove-chat-ab2026.duckdns.org',
          'X-Forwarded-Proto': 'https',
          'X-Forwarded-For': '203.0.113.10',
          'Origin': 'https://cove-chat-ab2026.duckdns.org'
        },
        body: JSON.stringify({ fullName: 'Alice', email: 'alice@example.com', phone: '9876543210', country: 'IN', password: 'Password123' })
      });
      expect(res.status).toBe(201);
      const setCookie = String(res.headers['set-cookie'] || '');
      expect(setCookie).toMatch(/cove_session=/);
      expect(setCookie).toMatch(/Secure/i);
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Strict/i);
    } finally {
      await new Promise((r) => server.close(r));
      try { app.locals.store.close(); } catch {}
      cleanupDb(dbPath);
      process.env = prev;
    }
  });

  test('cross-origin POST is rejected', async () => {
    const prev = { ...process.env };
    process.env.NODE_ENV = 'production';
    process.env.TRUST_PROXY = 'loopback';
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      const res = await req(port, {
        method: 'POST',
        path: '/signup',
        headers: {
          'Content-Type': 'application/json',
          'Host': 'cove-chat-ab2026.duckdns.org',
          'X-Forwarded-Proto': 'https',
          'Origin': 'https://evil.example.com'
        },
        body: JSON.stringify({ fullName: 'Alice', email: 'alice2@example.com', phone: '9876543211', country: 'IN', password: 'Password123' })
      });
      expect(res.status).toBe(403);
      expect(JSON.parse(res.body).code).toBe('ORIGIN_REJECTED');
    } finally {
      await new Promise((r) => server.close(r));
      try { app.locals.store.close(); } catch {}
      cleanupDb(dbPath);
      process.env = prev;
    }
  });

  test('spoofed X-Forwarded-Proto is ignored when TRUST_PROXY is disabled', async () => {
    const prev = { ...process.env };
    process.env.NODE_ENV = 'production';
    process.env.TRUST_PROXY = 'false';
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, port } = await start(app);
    try {
      // Direct HTTP request spoofing forwarded proto: origin https would only match if proto was trusted as https.
      // Since trust proxy is disabled, req.protocol remains http => origin mismatch => 403.
      const res = await req(port, {
        method: 'POST',
        path: '/signup',
        headers: {
          'Content-Type': 'application/json',
          'Host': '127.0.0.1:' + port,
          'X-Forwarded-Proto': 'https',
          'Origin': 'https://127.0.0.1:' + port
        },
        body: JSON.stringify({ fullName: 'Alice', email: 'alice3@example.com', phone: '9876543212', country: 'IN', password: 'Password123' })
      });
      expect(res.status).toBe(403);
    } finally {
      await new Promise((r) => server.close(r));
      try { app.locals.store.close(); } catch {}
      cleanupDb(dbPath);
      process.env = prev;
    }
  });

  test('CSP includes configured S3 bucket origin only (no wildcard)', async () => {
    const prev = { ...process.env };
    process.env.NODE_ENV = 'production';
    process.env.TRUST_PROXY = 'loopback';
    process.env.AWS_S3_BUCKET = 'cove-chat-media-ab2026';
    process.env.AWS_REGION = 'ap-southeast-2';
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, base } = await start(app);
    try {
      const res = await fetch(base + '/health');
      const csp = res.headers.get('content-security-policy') || '';
      expect(csp).toContain("img-src 'self' data: https://cove-chat-media-ab2026.s3.ap-southeast-2.amazonaws.com");
      expect(csp).toContain("media-src 'self' https://cove-chat-media-ab2026.s3.ap-southeast-2.amazonaws.com");
      expect(csp).not.toContain('*.amazonaws.com');
      expect(csp).toContain("script-src 'self'");
    } finally {
      await new Promise((r) => server.close(r));
      try { app.locals.store.close(); } catch {}
      cleanupDb(dbPath);
      process.env = prev;
    }
  });

  test('CSP has no S3 origin when bucket is not configured', async () => {
    const prev = { ...process.env };
    process.env.NODE_ENV = 'test';
    delete process.env.AWS_S3_BUCKET;
    delete process.env.AWS_REGION;
    process.env.TRUST_PROXY = 'false';
    const dbPath = tmpDb();
    const app = createApp({ databasePath: dbPath });
    const { server, base } = await start(app);
    try {
      const res = await fetch(base + '/health');
      const csp = res.headers.get('content-security-policy') || '';
      expect(csp).not.toContain('amazonaws.com');
      expect(csp).toContain("media-src 'self'");
    } finally {
      await new Promise((r) => server.close(r));
      try { app.locals.store.close(); } catch {}
      cleanupDb(dbPath);
      process.env = prev;
    }
  });
});
