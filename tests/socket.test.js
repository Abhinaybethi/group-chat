'use strict';
const { createApp } = require('../src/app');
const { attachLive } = require('../src/chat/live');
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
  return response.headers.get('set-cookie').split(';')[0];
}

function connect(cookie) {
  return new Promise((resolve, reject) => {
    const socket = createClient(base, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      extraHeaders: { Origin: base, ...(cookie ? { Cookie: cookie } : {}) }
    });
    sockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (error) => reject(error));
  });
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

async function send(cookie, conversationId, message) {
  return fetch(base + '/api/chat/conversations/' + conversationId + '/messages', {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message })
  });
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

test('authenticated Socket.IO connection succeeds', async () => {
  const cookie = await signup('socket1@example.com', '9876500001');
  const socket = await connect(cookie);
  expect(socket.connected).toBe(true);
  expect(socket.id).toBeTruthy();
});

test('unauthenticated Socket.IO connection is rejected', async () => {
  let error;
  try {
    await connect(null);
  } catch (caught) {
    error = caught;
  }
  expect(error).toBeTruthy();
  expect(error.message).toBe('Unauthenticated');
  expect(error.data).toEqual({ code: 'UNAUTHENTICATED' });
});

test('two authenticated clients receive the same persisted message', async () => {
  const cookieA = await signup('socket3a@example.com', '9876500003');
  const cookieB = await signup('socket3b@example.com', '9876500004');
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
  const cookie = await signup('socket4@example.com', '9876500005');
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
  const cookie = await signup('socket5@example.com', '9876500006');
  const socket = await connect(cookie);

  const ack = await new Promise((resolve, reject) => {
    socket.timeout(4000).emit('chat:ping', { nonce: 'nonce-1' }, (error, response) => {
      if (error) return reject(error);
      resolve(response);
    });
  });

  expect(ack).toMatchObject({ ok: true, pong: true, echo: 'nonce-1' });
  expect(typeof ack.userId).toBe('string');
  expect(typeof ack.at).toBe('string');
});

test('logout disconnects the authenticated socket', async () => {
  const cookie = await signup('socket6@example.com', '9876500007');
  const socket = await connect(cookie);
  const disconnected = once(socket, 'disconnect');

  const response = await fetch(base + '/api/auth/logout', { method: 'POST', headers: { Cookie: cookie } });
  expect(response.status).toBe(200);

  expect(await disconnected).toBe('io server disconnect');
  expect(socket.connected).toBe(false);
});
