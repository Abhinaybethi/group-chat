'use strict';
const crypto = require('node:crypto');
const { createApp } = require('../src/app');
const { attachLive } = require('../src/socket-io');
const { io: createClient } = require('socket.io-client');

let app;
let server;
let live;
let base;
let sockets = [];

async function signup(email, phone) {
  const response = await fetch(base + '/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: 'Socket User', email, phone, country: 'IN', password: 'Password123!'
    })
  });
  expect(response.status).toBe(201);
  const setCookie = response.headers.get('set-cookie') || '';
  const match = setCookie.match(/cove_session=([0-9a-f]{64})/);
  expect(match).toBeTruthy();
  const body = await response.json();
  return { cookie: setCookie.split(';')[0], token: match[1], user: body.user };
}

function connect(cookie, options = {}) {
  return new Promise((resolve, reject) => {
    const clientOptions = {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      extraHeaders: {
        ...(options.origin === null ? {} : { Origin: options.origin || base }),
        ...(cookie ? { Cookie: cookie } : {}),
        ...(options.headers || {})
      }
    };
    if (options.auth) clientOptions.auth = options.auth;
    const socket = createClient(base, clientOptions);
    sockets.push(socket);
    if (options.onReady) socket.once('chat:ready', options.onReady);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (error) => reject(error));
  });
}

async function rejectConnection(cookie, options = {}) {
  let error;
  try {
    await connect(cookie, options);
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeTruthy();
  return error;
}

function once(socket, event) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for ' + event)), 4000);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve, reject) => {
    socket.timeout(4000).emit(event, payload, (error, response) => {
      if (error) return reject(error);
      resolve(response);
    });
  });
}

function ping(socket, payload) {
  return emitAck(socket, 'chat:ping', payload);
}

async function waitUntil(predicate, label, timeout = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('Timed out waiting for ' + label);
}

async function send(cookie, conversationId, message) {
  return fetch(base + '/api/chat/conversations/' + conversationId + '/messages', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message })
  });
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

beforeEach(async () => {
  app = createApp({ databasePath: ':memory:' });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  live = attachLive(server, app);
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.disconnect();
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  await new Promise((resolve) => live.close(resolve));
  app.locals.store.close();
});

describe('Socket.IO real-time behaviour', () => {
  test('authenticated Socket.IO connection succeeds', async () => {
    const { cookie, user } = await signup('socket1@example.com', '9876500001');
    const socket = await connect(cookie);
    expect(socket.connected).toBe(true);
    expect(socket.id).toBeTruthy();
    expect(user.id).toBeTruthy();
  });

  test('two authenticated clients receive the same persisted message', async () => {
    const { cookie: cookieA } = await signup('socket3a@example.com', '9876500003');
    const { cookie: cookieB } = await signup('socket3b@example.com', '9876500004');
    const [clientA, clientB] = await Promise.all([connect(cookieA), connect(cookieB)]);

    const eventA = once(clientA, 'message.created');
    const eventB = once(clientB, 'message.created');

    const response = await send(cookieA, 'team', 'Socket hello');
    expect(response.status).toBe(201);
    const saved = (await response.json()).message;

    const [receivedA, receivedB] = await Promise.all([eventA, eventB]);
    expect(receivedA).toEqual({ type: 'message.created', conversationId: 'team', message: saved });
    expect(receivedB).toEqual(receivedA);
  });

  test('a live message is stored exactly once', async () => {
    const { cookie } = await signup('socket4@example.com', '9876500005');
    const socket = await connect(cookie);

    const event = once(socket, 'message.created');
    const response = await send(cookie, 'team', 'Persist once');
    expect(response.status).toBe(201);
    const saved = (await response.json()).message;

    const received = await event;
    expect(received.message.id).toBe(saved.id);

    const stored = app.locals.store.listMessages('team').filter((message) => message.id === saved.id);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toEqual(saved);
  });

  test('client-to-server chat:ping is acknowledged', async () => {
    const { cookie, user } = await signup('socket5@example.com', '9876500006');
    const socket = await connect(cookie);

    const ack = await ping(socket, { nonce: 'nonce-1' });

    expect(ack).toMatchObject({ ok: true, pong: true, echo: 'nonce-1' });
    expect(ack.userId).toBe(user.id);
    expect(typeof ack.at).toBe('string');
  });

  test('logout disconnects the authenticated socket', async () => {
    const { cookie } = await signup('socket6@example.com', '9876500007');
    const socket = await connect(cookie);
    const disconnected = once(socket, 'disconnect');

    const response = await fetch(base + '/api/auth/logout', { method: 'POST', headers: { Cookie: cookie } });
    expect(response.status).toBe(200);

    expect(await disconnected).toBe('io server disconnect');
    expect(socket.connected).toBe(false);
  });
});

describe('Socket authentication security', () => {
  test('missing session cookie is rejected', async () => {
    const error = await rejectConnection(null);
    expect(error.message).toBe('Unauthenticated');
    expect(error.data).toEqual({ code: 'UNAUTHENTICATED' });
  });

  test('invalid or tampered session cookie is rejected', async () => {
    const { token } = await signup('sec-invalid@example.com', '9876500011');

    const malformed = await rejectConnection('cove_session=not-a-valid-token');
    expect(malformed.data).toEqual({ code: 'UNAUTHENTICATED' });

    const lastCharacter = token.slice(-1) === 'a' ? 'b' : 'a';
    const tampered = await rejectConnection('cove_session=' + token.slice(0, -1) + lastCharacter);
    expect(tampered.data).toEqual({ code: 'UNAUTHENTICATED' });

    const unknown = await rejectConnection('cove_session=' + 'a'.repeat(64));
    expect(unknown.data).toEqual({ code: 'UNAUTHENTICATED' });
  });

  test('expired session is rejected', async () => {
    const { user } = await signup('sec-expired@example.com', '9876500012');
    const expiredToken = crypto.randomBytes(32).toString('hex');
    app.locals.store.saveSession(tokenHash(expiredToken), user.id, Date.now() - 1000);

    const error = await rejectConnection('cove_session=' + expiredToken);
    expect(error.message).toBe('Unauthenticated');
    expect(error.data).toEqual({ code: 'UNAUTHENTICATED' });
  });

  test('a session revoked while connected loses live access', async () => {
    const { cookie, token } = await signup('sec-revoked@example.com', '9876500013');
    const socket = await connect(cookie);
    const disconnected = once(socket, 'disconnect');

    app.locals.store.revokeSession(tokenHash(token));

    const ack = await ping(socket, { nonce: 'after-revoke' });
    expect(ack).toEqual({ ok: false, code: 'UNAUTHENTICATED' });
    expect(await disconnected).toBe('io server disconnect');
    expect(socket.connected).toBe(false);
  });

  test('client-supplied user identity cannot impersonate another user', async () => {
    const victim = await signup('sec-victim@example.com', '9876500014');
    const attacker = await signup('sec-attacker@example.com', '9876500015');

    let ready;
    const socket = await connect(attacker.cookie, {
      auth: { userId: victim.user.id, token: victim.token },
      onReady: (payload) => { ready = payload; }
    });
    await waitUntil(() => ready, 'chat:ready');

    // The server ignores identity fields supplied in the handshake auth payload.
    expect(ready.userId).toBe(attacker.user.id);
    expect(ready.userId).not.toBe(victim.user.id);

    // Identity fields supplied on an event payload are also ignored.
    const ack = await ping(socket, { userId: victim.user.id, nonce: 'spoof' });
    expect(ack.userId).toBe(attacker.user.id);
    expect(ack.userId).not.toBe(victim.user.id);
  });

  test('handshake auth cannot substitute for a session cookie', async () => {
    const victim = await signup('sec-nocookie@example.com', '9876500016');
    const error = await rejectConnection(null, { auth: { userId: victim.user.id, token: victim.token } });
    expect(error.data).toEqual({ code: 'UNAUTHENTICATED' });
  });

  test('cross-origin connection is rejected', async () => {
    const { cookie } = await signup('sec-origin@example.com', '9876500017');

    // The same cookie succeeds from the application origin...
    const sameOrigin = await connect(cookie, { origin: base });
    expect(sameOrigin.connected).toBe(true);
    sameOrigin.disconnect();

    // ...but is refused when the handshake comes from another origin.
    const error = await rejectConnection(cookie, { origin: 'http://attacker.example' });
    expect(error.message).toBe('websocket error');
  });
});

describe('modular Socket.IO architecture', () => {
  test('initialization is a singleton with preserved app interfaces', () => {
    expect(attachLive(server, app)).toBe(live);
    expect(app.locals.socketIO).toBe(live);
    expect(app.locals.broadcastMessage).toBe(live.broadcast);
    expect(app.locals.disconnectSession).toBe(live.disconnectSession);
    expect(live.io).toBeTruthy();
  });

  test('close stops lifecycle management and shuts the HTTP server cleanly', async () => {
    await new Promise((resolve) => live.close(resolve));

    expect(server.listening).toBe(false);
    expect(app.locals.broadcastMessage).toBeUndefined();
    expect(app.locals.disconnectSession).toBeUndefined();
    expect(app.locals.socketIO).toBeUndefined();

    // Shutdown is idempotent so server.js and tests can both call it.
    await new Promise((resolve) => live.close(resolve));
    expect(server.listening).toBe(false);
  });

  test('chat:join validates conversation rooms', async () => {
    const { cookie } = await signup('modular-join@example.com', '9876500020');
    const socket = await connect(cookie);

    expect(await emitAck(socket, 'chat:join', { conversationId: 'missing' }))
      .toEqual({ ok: false, code: 'CHAT_NOT_FOUND' });
    expect(await emitAck(socket, 'chat:join', { conversationId: 'team' }))
      .toEqual({ ok: true, conversationId: 'team' });
  });
});
