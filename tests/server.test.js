'use strict';

const http = require('http');
const { createApp } = require('../src/app');

let server;
let baseUrl;

beforeAll(async () => {
  server = http.createServer(createApp());
  await new Promise((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

afterAll(async () => {
  if (!server) return;
  if (typeof server.closeAllConnections === 'function') {
    server.closeAllConnections();
  }
  await new Promise((resolve) => server.close(resolve));
});

describe('Express routes', () => {
  test('GET /health reports a healthy service', async () => {
    const response = await fetch(baseUrl + '/health');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.service).toBe('group-chat-app');
    expect(body.phase).toBe(1);
    expect(typeof body.uptimeSeconds).toBe('number');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('serves the signup and login pages with security headers', async () => {
    const signup = await fetch(baseUrl + '/signup');
    const signupHtml = await signup.text();

    expect(signup.status).toBe(200);
    expect(signup.headers.get('content-type')).toContain('text/html');
    expect(signupHtml).toContain('id="signup-form"');
    expect(signupHtml).toContain('/js/signup.js');

    const login = await fetch(baseUrl + '/login');
    const loginHtml = await login.text();

    expect(login.status).toBe(200);
    expect(loginHtml).toContain('id="login-form"');
    expect(loginHtml).toContain('/js/login.js');

    const csp = signup.headers.get('content-security-policy');
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(signup.headers.get('x-content-type-options')).toBe('nosniff');
    expect(signup.headers.get('x-frame-options')).toBe('DENY');
  });

  test('redirects the root route to /signup', async () => {
    const response = await fetch(baseUrl + '/', { redirect: 'manual' });

    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('/signup');
  });

  test('POST /signup rejects invalid data with field errors', async () => {
    const response = await fetch(baseUrl + '/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'A',
        email: 'not-an-email',
        phone: '12345',
        country: 'IN',
        password: 'short'
      })
    });

    const body = await response.json();

    expect(response.status).toBe(422);
    expect(body.ok).toBe(false);
    expect(body.code).toBe('VALIDATION_ERROR');
    expect(body.errors.fullName).toBeTruthy();
    expect(body.errors.email).toBeTruthy();
    expect(body.errors.phone).toBeTruthy();
    expect(body.errors.password).toBeTruthy();
  });

  test('POST /signup validates successfully without creating an account', async () => {
    const response = await fetch(baseUrl + '/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Aarav Sharma',
        email: 'aarav@example.com',
        phone: '+91 98765 43210',
        country: 'IN',
        password: 'CoveChat2026'
      })
    });

    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.validated).toBe(true);
    expect(body.authenticated).toBe(false);
    expect(body.code).toBe('AUTH_NOT_IMPLEMENTED');
    expect(body.phase).toBe(2);
    expect(body.message).toMatch(/Phase 2/);
    expect(body.message).toMatch(/nothing was saved/i);
    expect(JSON.stringify(body)).not.toContain('CoveChat2026');
    expect(body).not.toHaveProperty('password');
    expect(body).not.toHaveProperty('token');
  });

  test('POST /login rejects an invalid identifier and accepts a valid one', async () => {
    const invalid = await fetch(baseUrl + '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: 'not-an-identifier', password: 'CoveChat2026' })
    });
    const invalidBody = await invalid.json();

    expect(invalid.status).toBe(422);
    expect(invalidBody.errors.identifier).toBeTruthy();

    const valid = await fetch(baseUrl + '/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier: '+91 98765 43210', password: 'CoveChat2026' })
    });
    const validBody = await valid.json();

    expect(valid.status).toBe(200);
    expect(validBody.code).toBe('AUTH_NOT_IMPLEMENTED');
    expect(validBody.authenticated).toBe(false);
    expect(validBody.message).toMatch(/Phase 2/);
    expect(JSON.stringify(validBody)).not.toContain('CoveChat2026');
  });

  test('returns 404 for unknown pages and 400 for malformed JSON', async () => {
    const missing = await fetch(baseUrl + '/does-not-exist');
    expect(missing.status).toBe(404);

    const malformed = await fetch(baseUrl + '/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken":'
    });

    expect(malformed.status).toBe(400);
    expect((await malformed.json()).code).toBe('INVALID_JSON');
  });
});
