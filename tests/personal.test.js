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

async function signup(name, email, phone) {
  const response = await fetch(base + '/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fullName: name, email, phone, country: 'IN', password: 'Password123!' })
  });
  expect(response.status).toBe(201);
  const body = await response.json();
  return { cookie: response.headers.get('set-cookie').split(';')[0], user: body.user };
}

function connect(cookie) {
  return new Promise((resolve, reject) => {
    const socket = createClient(base, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      extraHeaders: { Origin: base, Cookie: cookie },
      auth: { token: cookie }
    });
    sockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function once(socket, event, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for ' + event)), timeout);
    socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
  });
}

function emitAck(socket, event, payload, timeout = 4000) {
  return new Promise((resolve, reject) => {
    socket.timeout(timeout).emit(event, payload, (err, response) => {
      if (err) return reject(err);
      resolve(response);
    });
  });
}

async function waitFor(predicate, timeout = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('waitFor timeout');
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

test('email search and canonical direct conversation creation prevents duplicates', async () => {
  const a = await signup('Alice One', 'alice@example.com', '9000000001');
  const b = await signup('Bob Two', 'bob@example.com', '9000000002');

  const lookup = await fetch(base + '/api/chat/users?email=BOB%40EXAMPLE.COM', { headers: { Cookie: a.cookie } });
  expect(lookup.status).toBe(200);
  expect(await lookup.json()).toEqual({ ok: true, user: { id: b.user.id, fullName: 'Bob Two', email: 'bob@example.com' } });

  const self = await fetch(base + '/api/chat/users?email=alice%40example.com', { headers: { Cookie: a.cookie } });
  expect(self.status).toBe(400);

  const missing = await fetch(base + '/api/chat/users?email=nobody%40example.com', { headers: { Cookie: a.cookie } });
  expect(missing.status).toBe(404);

  const create = await fetch(base + '/api/chat/conversations/direct', {
    method: 'POST', headers: { Cookie: a.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'bob@example.com' })
  });
  expect(create.status).toBe(200);
  const first = (await create.json()).conversation;
  expect(first.type).toBe('direct');
  expect(first.participant.email).toBe('bob@example.com');

  const again = await fetch(base + '/api/chat/conversations/direct', {
    method: 'POST', headers: { Cookie: a.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'BOB@example.com' })
  });
  const second = (await again.json()).conversation;
  expect(second.id).toBe(first.id);

  const reverse = await fetch(base + '/api/chat/conversations/direct', {
    method: 'POST', headers: { Cookie: b.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'alice@example.com' })
  });
  const third = (await reverse.json()).conversation;
  expect(third.id).toBe(first.id);

  const directRows = app.locals.store.listConversations(a.user.id).filter((c) => c.type === 'direct');
  expect(directRows).toHaveLength(1);
});

test('dynamic room joining and leaving enforce membership authorization', async () => {
  const a = await signup('Alice Join', 'join-a@example.com', '9000000011');
  const b = await signup('Bob Join', 'join-b@example.com', '9000000012');
  const c = await signup('Cara Join', 'join-c@example.com', '9000000013');
  const conv = app.locals.store.createOrGetDirectConversation(a.user.id, b.user.id);

  const socketA = await connect(a.cookie);
  const socketC = await connect(c.cookie);

  expect(await emitAck(socketA, 'join_room', { conversationId: conv.id })).toEqual({ ok: true, conversationId: conv.id });
  expect(await emitAck(socketA, 'leave_room', { conversationId: conv.id })).toEqual({ ok: true, conversationId: conv.id });
  expect(await emitAck(socketA, 'join_room', { conversationId: conv.id })).toEqual({ ok: true, conversationId: conv.id });

  const denied = await emitAck(socketC, 'join_room', { conversationId: conv.id });
  expect(denied).toEqual({ ok: false, code: 'FORBIDDEN' });

  const bad = await emitAck(socketA, 'join_room', { conversationId: 'missing' });
  expect(bad).toEqual({ ok: false, code: 'CHAT_NOT_FOUND' });
});

test('private new_message delivers to intended recipient without leaking to a third user', async () => {
  const a = await signup('Alice Msg', 'msg-a@example.com', '9000000021');
  const b = await signup('Bob Msg', 'msg-b@example.com', '9000000022');
  const c = await signup('Cara Msg', 'msg-c@example.com', '9000000023');
  const conv = app.locals.store.createOrGetDirectConversation(a.user.id, b.user.id);

  const [socketA, socketB, socketC] = await Promise.all([connect(a.cookie), connect(b.cookie), connect(c.cookie)]);
  expect(await emitAck(socketA, 'join_room', { conversationId: conv.id })).toMatchObject({ ok: true });
  expect(await emitAck(socketB, 'join_room', { conversationId: conv.id })).toMatchObject({ ok: true });

  const receivedB = [];
  const receivedC = [];
  socketB.on('new_message', (payload) => receivedB.push(payload));
  socketC.on('new_message', (payload) => receivedC.push(payload));

  const clientMessageId = 'client-msg-1';
  const ack = await emitAck(socketA, 'new_message', { conversationId: conv.id, message: 'hello privately', clientMessageId });
  expect(ack.ok).toBe(true);
  expect(ack.message.text).toBe('hello privately');
  expect(ack.message.userId).toBe(a.user.id);
  expect(ack.message.clientMessageId).toBe(clientMessageId);

  await waitFor(() => receivedB.length === 1);
  await new Promise((r) => setTimeout(r, 250));
  expect(receivedC).toHaveLength(0);
  expect(receivedB[0].conversationId).toBe(conv.id);
  expect(receivedB[0].message.id).toBe(ack.message.id);

  // Duplicate retry with the same clientMessageId must not create a second row.
  const retry = await emitAck(socketA, 'new_message', { conversationId: conv.id, message: 'hello privately', clientMessageId });
  expect(retry.ok).toBe(true);
  expect(retry.message.id).toBe(ack.message.id);
  const rows = app.locals.store.listMessages(conv.id).filter((m) => m.text === 'hello privately');
  expect(rows).toHaveLength(1);

  const denied = await emitAck(socketC, 'new_message', { conversationId: conv.id, message: 'steal', clientMessageId: 'x' });
  expect(denied).toEqual({ ok: false, code: 'FORBIDDEN' });
});

test('conversation switching and inactive-chat notifications avoid stale leakage and duplicate events', async () => {
  const a = await signup('Alice Switch', 'switch-a@example.com', '9000000031');
  const b = await signup('Bob Switch', 'switch-b@example.com', '9000000032');
  const c = await signup('Cara Switch', 'switch-c@example.com', '9000000033');
  const ab = app.locals.store.createOrGetDirectConversation(a.user.id, b.user.id);
  const ac = app.locals.store.createOrGetDirectConversation(a.user.id, c.user.id);

  const [socketA, socketB, socketC] = await Promise.all([connect(a.cookie), connect(b.cookie), connect(c.cookie)]);
  expect((await emitAck(socketA, 'join_room', { conversationId: ab.id })).ok).toBe(true);
  // Switch active room A: leave AB, join AC.
  expect((await emitAck(socketA, 'leave_room', { conversationId: ab.id })).ok).toBe(true);
  expect((await emitAck(socketA, 'join_room', { conversationId: ac.id })).ok).toBe(true);
  // B stays joined to AB.
  expect((await emitAck(socketB, 'join_room', { conversationId: ab.id })).ok).toBe(true);

  const seenA = [];
  const seenB = [];
  socketA.on('new_message', (p) => seenA.push(p));
  socketB.on('new_message', (p) => seenB.push(p));

  // Message in AC should reach A (active room/member) but NOT B.
  const acAck = await emitAck(socketA, 'new_message', { conversationId: ac.id, message: 'for cara only', clientMessageId: 'ac-1' });
  expect(acAck.ok).toBe(true);
  await waitFor(() => seenA.some((p) => p.message.id === acAck.message.id));
  await new Promise((r) => setTimeout(r, 250));
  expect(seenB.some((p) => p.message.id === acAck.message.id)).toBe(false);

  // Message in AB from B should be delivered to A's notification channel even though A left AB room.
  const abAck = await emitAck(socketB, 'new_message', { conversationId: ab.id, message: 'from bob', clientMessageId: 'ab-1' });
  expect(abAck.ok).toBe(true);
  await waitFor(() => seenA.some((p) => p.message.id === abAck.message.id));

  // No duplicate DB rows.
  expect(app.locals.store.listMessages(ac.id).filter((m) => m.text === 'for cara only')).toHaveLength(1);
  expect(app.locals.store.listMessages(ab.id).filter((m) => m.text === 'from bob')).toHaveLength(1);
});

test('reconnection restores active room access and missed messages persist in DB', async () => {
  const a = await signup('Alice Re', 're-a@example.com', '9000000041');
  const b = await signup('Bob Re', 're-b@example.com', '9000000042');
  const conv = app.locals.store.createOrGetDirectConversation(a.user.id, b.user.id);

  let socketA = await connect(a.cookie);
  const socketB = await connect(b.cookie);
  expect((await emitAck(socketA, 'join_room', { conversationId: conv.id })).ok).toBe(true);
  expect((await emitAck(socketB, 'join_room', { conversationId: conv.id })).ok).toBe(true);

  socketA.disconnect();
  await waitFor(() => !socketA.connected);

  const missedAck = await emitAck(socketB, 'new_message', { conversationId: conv.id, message: 'missed while offline', clientMessageId: 'missed-1' });
  expect(missedAck.ok).toBe(true);

  socketA = await connect(a.cookie);
  expect((await emitAck(socketA, 'join_room', { conversationId: conv.id })).ok).toBe(true);

  const history = await fetch(base + '/api/chat/conversations/' + conv.id + '/messages', { headers: { Cookie: a.cookie } });
  expect(history.status).toBe(200);
  const messages = (await history.json()).messages;
  expect(messages.filter((m) => m.text === 'missed while offline')).toHaveLength(1);

  // Can send again after reconnect.
  const after = await emitAck(socketA, 'new_message', { conversationId: conv.id, message: 'after reconnect', clientMessageId: 'after-1' });
  expect(after.ok).toBe(true);
  const stored = app.locals.store.listMessages(conv.id);
  expect(stored.some((m) => m.text === 'after reconnect')).toBe(true);
});
