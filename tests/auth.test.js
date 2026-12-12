'use strict';
const http = require('node:http');
const { createApp } = require('../src/app');
let app, server, baseUrl;

async function post(path, body, cookie) {
  return fetch(baseUrl + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body)
  });
}

beforeAll(async () => {
  app = createApp({ databasePath: ':memory:' });
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});
afterAll(async () => {
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  app.locals.store.close();
});

const user = { fullName: 'Aarav Sharma', email: 'Aarav@example.com', phone: '9876543210', country: 'IN', password: 'CoveChat2026!' };
let cookie;

test('signup creates account with hashed password and HttpOnly session', async () => {
  const response = await post('/signup', user);
  const data = await response.json();
  expect(response.status).toBe(201);
  expect(data.code).toBe('ACCOUNT_CREATED');
  expect(data.authenticated).toBe(true);
  expect(data.user.email).toBe('aarav@example.com');
  expect(data.user.phone).toBe('+919876543210');
  expect(JSON.stringify(data)).not.toContain(user.password);
  const setCookie = response.headers.get('set-cookie');
  expect(setCookie).toContain('cove_session=');
  expect(setCookie).toContain('HttpOnly');
  expect(setCookie).toContain('SameSite=Strict');
  cookie = setCookie.split(';')[0];
  const stored = app.locals.store.findUser('email', 'aarav@example.com');
  expect(stored.password_hash).toMatch(/^scrypt\$/);
  expect(stored.password_hash).not.toContain(user.password);
});

test('duplicate signup rejects email and phone', async () => {
  const response = await post('/signup', { ...user, email: 'AARAV@example.com' });
  expect(response.status).toBe(409);
  expect((await response.json()).code).toBe('ACCOUNT_EXISTS');
});

test('wrong password fails with generic error', async () => {
  const response = await post('/login', { identifier: 'aarav@example.com', password: 'NotThePassword22' });
  expect(response.status).toBe(401);
  expect((await response.json()).code).toBe('INVALID_CREDENTIALS');
  expect(response.headers.get('set-cookie')).toBeNull();
});

test('login works with email and international phone', async () => {
  for (const identifier of ['Aarav@example.com', '+919876543210']) {
    const response = await post('/login', { identifier, password: user.password });
    expect(response.status).toBe(200);
    expect((await response.json()).code).toBe('LOGIN_SUCCESS');
    cookie = response.headers.get('set-cookie').split(';')[0];
  }
});

test('me requires active session', async () => {
  expect((await fetch(baseUrl + '/api/auth/me')).status).toBe(401);
  const response = await fetch(baseUrl + '/api/auth/me', { headers: { Cookie: cookie } });
  const data = await response.json();
  expect(response.status).toBe(200);
  expect(data.user.fullName).toBe('Aarav Sharma');
  expect(JSON.stringify(data)).not.toContain(user.password);
});

test('logout revokes session', async () => {
  const response = await post('/api/auth/logout', {}, cookie);
  expect(response.status).toBe(200);
  const me = await fetch(baseUrl + '/api/auth/me', { headers: { Cookie: cookie } });
  expect(me.status).toBe(401);
});

test('rejects cross-origin mutations', async () => {
  const response = await fetch(baseUrl + '/signup', {
    method: 'POST', headers: { Origin: 'https://not-cove.example', 'Content-Type': 'application/json' },
    body: JSON.stringify(user)
  });
  expect(response.status).toBe(403);
});
