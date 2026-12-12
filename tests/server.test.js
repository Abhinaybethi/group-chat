'use strict';

const http = require('http');
const { createApp } = require('../src/app');

let server;
let baseUrl;

beforeAll(async () => {
  server = http.createServer(createApp({ databasePath: ':memory:' }));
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
  server.listeners('request')[0].locals.store.close();
});

describe('Express routes', () => {
  test('GET /health reports a healthy service', async () => {
    const response = await fetch(baseUrl + '/health');
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.service).toBe('group-chat-app');
    expect(body.phase).toBe(2);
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

  test('valid signup creates account and duplicate is rejected', async () => {
    const payload = { fullName: 'Aarav Sharma', email: 'aarav@example.com', phone: '+91 98765 43210', country: 'IN', password: 'CoveChat2026' };
    const response = await fetch(baseUrl + '/signup', { method:'POST', headers: {'Content-Type':'application/json'}, body:JSON.stringify(payload) });
    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.code).toBe('ACCOUNT_CREATED');
    expect(body.authenticated).toBe(true);
    expect(JSON.stringify(body)).not.toContain(payload.password);
    const duplicate = await fetch(baseUrl + '/signup', { method:'POST', headers: {'Content-Type':'application/json'}, body:JSON.stringify(payload) });
    expect(duplicate.status).toBe(409);
  });

  test('POST /login validates identifier and rejects wrong password', async () => {
    const invalid = await fetch(baseUrl + '/login', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier:'not-an-identifier',password:'CoveChat2026'})});
    expect(invalid.status).toBe(422);
    const wrong = await fetch(baseUrl + '/login', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identifier:'aarav@example.com',password:'WrongPassword2026'})});
    expect(wrong.status).toBe(401);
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
