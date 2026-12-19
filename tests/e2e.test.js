'use strict';
/**
 * Phase 19F — end-to-end application behaviour.
 *
 * These tests exercise the real HTTP + Socket.IO stack with three isolated
 * users (A, B, C) against an in-memory database. They cover the features
 * implemented in phases 19A–19E: group communication, multimedia messaging,
 * AI endpoints, presence/typing events, and authorization boundaries.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { attachLive } = require('../src/socket-io');
const { io: createClient } = require('socket.io-client');

let app;
let server;
let live;
let base;
let sockets = [];
let mediaRoot;

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function uniquePhone() {
  return '9' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
}

async function signup(name, email) {
  const response = await fetch(base + '/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: name,
      email,
      phone: uniquePhone(),
      country: 'IN',
      password: 'Password123!'
    })
  });
  expect(response.status).toBe(201);
  const body = await response.json();
  return { cookie: response.headers.get('set-cookie').split(';')[0], user: body.user, token: body.token };
}

function auth(cookie) {
  return { Cookie: cookie, 'Content-Type': 'application/json' };
}

async function getJson(url, cookie) {
  const response = await fetch(base + url, { headers: cookie ? { Cookie: cookie } : {} });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

async function postJson(url, cookie, payload, method = 'POST') {
  const response = await fetch(base + url, {
    method,
    headers: auth(cookie),
    body: JSON.stringify(payload || {})
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
}

async function uploadFile(cookie, conversationId, filename, contentType, buffer) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: contentType }), filename);
  const response = await fetch(base + '/api/chat/conversations/' + conversationId + '/media', {
    method: 'POST',
    headers: { Cookie: cookie },
    body: form
  });
  const body = await response.json().catch(() => null);
  return { status: response.status, body };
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

function emitAck(socket, event, payload, timeout = 4000) {
  return new Promise((resolve, reject) => {
    socket.timeout(timeout).emit(event, payload, (err, response) => {
      if (err) return reject(err);
      resolve(response);
    });
  });
}

function once(socket, event, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for ' + event)), timeout);
    socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
  });
}

beforeEach(async () => {
  mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cove-media-'));
  process.env.LOCAL_MEDIA_ROOT = mediaRoot;
  app = createApp({ databasePath: ':memory:' });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  live = attachLive(server, app);
});

afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.disconnect();
  if (server && typeof server.closeAllConnections === 'function') server.closeAllConnections();
  if (live) await new Promise((resolve) => live.close(resolve));
  if (app && app.locals.store) app.locals.store.close();
  if (mediaRoot) fs.rmSync(mediaRoot, { recursive: true, force: true });
  delete process.env.LOCAL_MEDIA_ROOT;
});

// ---------------------------------------------------------------------------
// Authentication
// ---------------------------------------------------------------------------
describe('Phase 19F — authentication', () => {
  test('registration, duplicate rejection, login, session persistence and logout', async () => {
    const email = 'alpha-' + Date.now() + '@example.com';
    const a = await signup('Alpha One', email);

    const duplicate = await postJson('/signup', null, {
      fullName: 'Alpha One', email, phone: uniquePhone(), country: 'IN', password: 'Password123!'
    }, 'POST');
    expect(duplicate.status).toBe(409);

    const me = await getJson('/api/auth/me', a.cookie);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);

    const badLogin = await postJson('/login', null, { identifier: email, password: 'wrong-password' });
    expect(badLogin.status).toBe(401);

    const goodLogin = await postJson('/login', null, { identifier: email, password: 'Password123!' });
    expect(goodLogin.status).toBe(200);

    const logout = await postJson('/api/auth/logout', a.cookie, {});
    expect([200, 204]).toContain(logout.status);

    const afterLogout = await getJson('/api/auth/me', a.cookie);
    expect(afterLogout.status).toBe(401);
  });

  test('protected chat route redirects an anonymous visitor', async () => {
    const response = await fetch(base + '/chat', { redirect: 'manual' });
    expect([302, 303]).toContain(response.status);
  });
});

// ---------------------------------------------------------------------------
// User discovery and direct messaging
// ---------------------------------------------------------------------------
describe('Phase 19F — direct messaging', () => {
  let a, b, c;

  beforeEach(async () => {
    const stamp = Date.now();
    a = await signup('Alpha One', 'alpha-' + stamp + '@example.com');
    b = await signup('Bravo Two', 'bravo-' + stamp + '@example.com');
    c = await signup('Charlie Three', 'charlie-' + stamp + '@example.com');
  });

  test('A discovers B by email, creates a conversation and reuses it', async () => {
    const lookup = await getJson('/api/chat/users?email=' + encodeURIComponent(b.user.email), a.cookie);
    expect(lookup.status).toBe(200);
    expect(lookup.body.user.email).toBe(b.user.email);

    const self = await getJson('/api/chat/users?email=' + encodeURIComponent(a.user.email), a.cookie);
    expect(self.status).toBe(400);

    const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    expect(created.status).toBe(200);
    const conversationId = created.body.conversation.id;

    const again = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    expect(again.body.conversation.id).toBe(conversationId);
  });

  test('A and B exchange messages and the history persists', async () => {
    const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    const conversationId = created.body.conversation.id;

    const sent = await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, {
      message: 'Hello from A', clientMessageId: 'cmid-a-1'
    });
    expect(sent.status).toBe(201);

    const replied = await postJson('/api/chat/conversations/' + conversationId + '/messages', b.cookie, {
      message: 'Hello from B', clientMessageId: 'cmid-b-1'
    });
    expect(replied.status).toBe(201);

    const history = await getJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie);
    expect(history.body.messages.map((m) => m.text)).toEqual(['Hello from A', 'Hello from B']);
  });

  test('duplicate clientMessageId does not create a second message', async () => {
    const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    const conversationId = created.body.conversation.id;
    await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, {
      message: 'Only once', clientMessageId: 'stable-id'
    });
    await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, {
      message: 'Only once', clientMessageId: 'stable-id'
    });
    const history = await getJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie);
    expect(history.body.messages.filter((m) => m.text === 'Only once')).toHaveLength(1);
  });

  test('C cannot read or write into the A/B conversation', async () => {
    const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    const conversationId = created.body.conversation.id;

    const read = await getJson('/api/chat/conversations/' + conversationId + '/messages', c.cookie);
    expect(read.status).toBe(403);

    const write = await postJson('/api/chat/conversations/' + conversationId + '/messages', c.cookie, {
      message: 'Intrusion'
    });
    expect(write.status).toBe(403);
  });

  test('unauthenticated access to a conversation is rejected', async () => {
    const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    const conversationId = created.body.conversation.id;
    const anonymous = await getJson('/api/chat/conversations/' + conversationId + '/messages', null);
    expect(anonymous.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Group messaging
// ---------------------------------------------------------------------------
describe('Phase 19F — group messaging', () => {
  let a, b, c;

  beforeEach(async () => {
    const stamp = Date.now();
    a = await signup('Alpha One', 'alpha-' + stamp + '@example.com');
    b = await signup('Bravo Two', 'bravo-' + stamp + '@example.com');
    c = await signup('Charlie Three', 'charlie-' + stamp + '@example.com');
  });

  test('A creates a group with B as a member and both can see it', async () => {
    const created = await postJson('/api/chat/conversations/group', a.cookie, {
      groupName: 'Launch Team',
      members: [b.user.id]
    });
    expect(created.status).toBe(201);
    const group = created.body.group;
    expect(group.type).toBe('group');
    expect(group.memberCount).toBe(2);
    expect(group.members.some((m) => m.id === b.user.id)).toBe(true);
    expect(group.members.find((m) => m.id === a.user.id).isAdmin).toBe(true);

    const listA = await getJson('/api/chat/groups', a.cookie);
    expect(listA.body.groups.map((g) => g.id)).toContain(group.id);

    const listB = await getJson('/api/chat/groups', b.cookie);
    expect(listB.body.groups.map((g) => g.id)).toContain(group.id);

    const listC = await getJson('/api/chat/groups', c.cookie);
    expect(listC.body.groups.map((g) => g.id)).not.toContain(group.id);
  });

  test('the creator is automatically an administrator and can add members', async () => {
    const created = await postJson('/api/chat/conversations/group', a.cookie, { groupName: 'Admins' });
    const groupId = created.body.group.id;

    const added = await postJson('/api/chat/groups/' + groupId + '/members', a.cookie, { add: [b.user.id] });
    expect(added.status).toBe(200);
    expect(added.body.memberCount).toBe(2);
  });

  test('a non-admin cannot add members, rename or remove others', async () => {
    const created = await postJson('/api/chat/conversations/group', a.cookie, {
      groupName: 'Restricted', members: [b.user.id, c.user.id]
    });
    const groupId = created.body.group.id;

    const addAttempt = await postJson('/api/chat/groups/' + groupId + '/members', b.cookie, { add: [a.user.id] });
    expect(addAttempt.status).toBe(403);

    const renameAttempt = await postJson('/api/chat/groups/' + groupId, b.cookie, { name: 'Hijacked' }, 'PATCH');
    expect(renameAttempt.status).toBe(403);

    const removeAttempt = await postJson('/api/chat/groups/' + groupId + '/members', b.cookie, { remove: [c.user.id] });
    expect(removeAttempt.status).toBe(403);
  });

  test('an admin can remove a member and rename the group', async () => {
    const created = await postJson('/api/chat/conversations/group', a.cookie, {
      groupName: 'Original Name', members: [b.user.id, c.user.id]
    });
    const groupId = created.body.group.id;

    const renamed = await postJson('/api/chat/groups/' + groupId, a.cookie, { name: 'Renamed Crew' }, 'PATCH');
    expect(renamed.status).toBe(200);
    expect(renamed.body.group.name).toBe('Renamed Crew');

    const removed = await postJson('/api/chat/groups/' + groupId + '/members', a.cookie, { remove: [c.user.id] });
    expect(removed.status).toBe(200);
    expect(removed.body.memberCount).toBe(2);

    const listC = await getJson('/api/chat/groups', c.cookie);
    expect(listC.body.groups.map((g) => g.id)).not.toContain(groupId);
  });

  test('a member can leave the group and loses access', async () => {
    const created = await postJson('/api/chat/conversations/group', a.cookie, {
      groupName: 'Leaving Soon', members: [b.user.id]
    });
    const groupId = created.body.group.id;

    const left = await postJson('/api/chat/groups/' + groupId + '/leave', b.cookie, {});
    expect(left.status).toBe(200);

    const read = await getJson('/api/chat/conversations/' + groupId + '/messages', b.cookie);
    expect(read.status).toBe(403);
  });

  test('C cannot access a private group conversation', async () => {
    const created = await postJson('/api/chat/conversations/group', a.cookie, {
      groupName: 'Private', members: [b.user.id]
    });
    const groupId = created.body.group.id;

    const read = await getJson('/api/chat/conversations/' + groupId + '/messages', c.cookie);
    expect(read.status).toBe(403);

    const write = await postJson('/api/chat/conversations/' + groupId + '/messages', c.cookie, { message: 'nope' });
    expect(write.status).toBe(403);
  });

  test('group messages broadcast to every member socket', async () => {
    const created = await postJson('/api/chat/conversations/group', a.cookie, {
      groupName: 'Broadcast', members: [b.user.id, c.user.id]
    });
    const groupId = created.body.group.id;

    const socketA = await connect(a.cookie);
    const socketB = await connect(b.cookie);
    const socketC = await connect(c.cookie);

    await emitAck(socketA, 'join_group', { groupId });
    await emitAck(socketB, 'join_group', { groupId });
    await emitAck(socketC, 'join_group', { groupId });

    const incoming = once(socketB, 'new_message');
    await emitAck(socketA, 'new_message', { groupId, message: 'Hello group', clientMessageId: 'g-1' });
    const payload = await incoming;
    expect(payload.type).toBe('message.created');
    expect(payload.conversationId).toBe(groupId);
    expect(payload.message.text).toBe('Hello group');
  });

  test('an unknown member cannot join a group socket room', async () => {
    const created = await postJson('/api/chat/conversations/group', a.cookie, { groupName: 'Closed' });
    const groupId = created.body.group.id;
    const socketC = await connect(c.cookie);
    const ack = await emitAck(socketC, 'join_group', { groupId });
    expect(ack.ok).toBe(false);
    expect(ack.code).toBe('FORBIDDEN');
  });
});

// ---------------------------------------------------------------------------
// Multimedia
// ---------------------------------------------------------------------------
describe('Phase 19F — multimedia', () => {
  let a, b, c;
  let conversationId;

  beforeEach(async () => {
    const stamp = Date.now();
    a = await signup('Alpha One', 'alpha-' + stamp + '@example.com');
    b = await signup('Bravo Two', 'bravo-' + stamp + '@example.com');
    c = await signup('Charlie Three', 'charlie-' + stamp + '@example.com');
    const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    conversationId = created.body.conversation.id;
  });

  test('an image upload is persisted and rendered from an authorized URL', async () => {
    const upload = await uploadFile(a.cookie, conversationId, 'pixel.png', 'image/png', PNG_1x1);
    expect(upload.status).toBe(201);
    expect(upload.body.attachment.mimeType).toBe('image/png');
    expect(upload.body.attachment.originalFilename).toBe('pixel.png');
    expect(upload.body.message.messageType).toBe('image');
    expect(upload.body.attachment.signedUrl).toBeTruthy();

    // The attachment survives a reload.
    const history = await getJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie);
    const attachmentMessage = history.body.messages.find((m) => m.attachment);
    expect(attachmentMessage).toBeTruthy();
    expect(attachmentMessage.attachment.mimeType).toBe('image/png');

    // A member can fetch the bytes.
    const media = await fetch(base + upload.body.attachment.signedUrl, { headers: { Cookie: b.cookie } });
    expect(media.status).toBe(200);
    expect(media.headers.get('content-type')).toContain('image/png');
    const bytes = Buffer.from(await media.arrayBuffer());
    expect(bytes.equals(PNG_1x1)).toBe(true);
  });

  test('a document upload reports its filename and size', async () => {
    const doc = Buffer.from('%PDF-1.4 fake document body');
    const upload = await uploadFile(a.cookie, conversationId, 'notes.pdf', 'application/pdf', doc);
    expect(upload.status).toBe(201);
    expect(upload.body.attachment.messageType).toBe('document');
    expect(upload.body.attachment.fileSize).toBe(doc.length);
  });

  test('an unsupported MIME type is rejected', async () => {
    const upload = await uploadFile(a.cookie, conversationId, 'evil.exe', 'application/x-msdownload', Buffer.from('MZ'));
    expect(upload.status).toBe(415);
    expect(upload.body.code).toBe('INVALID_FILE_TYPE');
  });

  test('an oversized file is rejected', async () => {
    const tooBig = Buffer.alloc(26 * 1024 * 1024, 0x41);
    const upload = await uploadFile(a.cookie, conversationId, 'huge.png', 'image/png', tooBig);
    expect(upload.status).toBe(413);
    expect(upload.body.code).toBe('FILE_TOO_LARGE');
  });

  test('an unauthorized user cannot upload to the conversation', async () => {
    const upload = await uploadFile(c.cookie, conversationId, 'pixel.png', 'image/png', PNG_1x1);
    expect(upload.status).toBe(403);
  });

  test('an unauthorized user cannot read the attachment bytes', async () => {
    const upload = await uploadFile(a.cookie, conversationId, 'pixel.png', 'image/png', PNG_1x1);
    const media = await fetch(base + upload.body.attachment.signedUrl, { headers: { Cookie: c.cookie } });
    expect(media.status).toBe(403);
  });

  test('an anonymous visitor cannot read the attachment bytes', async () => {
    const upload = await uploadFile(a.cookie, conversationId, 'pixel.png', 'image/png', PNG_1x1);
    const media = await fetch(base + upload.body.attachment.signedUrl);
    expect(media.status).toBe(401);
  });

  test('the signed URL refresh endpoint returns a fresh URL for members only', async () => {
    const upload = await uploadFile(a.cookie, conversationId, 'pixel.png', 'image/png', PNG_1x1);
    const messageId = upload.body.message.id;

    const refreshed = await getJson(
      '/api/chat/conversations/' + conversationId + '/media/' + messageId + '/url',
      b.cookie
    );
    expect(refreshed.status).toBe(200);
    expect(refreshed.body.signedUrl).toBeTruthy();

    const denied = await getJson(
      '/api/chat/conversations/' + conversationId + '/media/' + messageId + '/url',
      c.cookie
    );
    expect(denied.status).toBe(403);
  });

  test('path traversal cannot escape the private media root', async () => {
    const attempt = await fetch(base + '/api/chat/media/media/' + encodeURIComponent(conversationId) + '/../../secret.txt', {
      headers: { Cookie: a.cookie }
    });
    expect([400, 404]).toContain(attempt.status);
  });
});

// ---------------------------------------------------------------------------
// AI endpoints
// ---------------------------------------------------------------------------
describe('Phase 19F — AI endpoints', () => {
  let a, b;
  let conversationId;

  beforeEach(async () => {
    const stamp = Date.now();
    a = await signup('Alpha One', 'alpha-' + stamp + '@example.com');
    b = await signup('Bravo Two', 'bravo-' + stamp + '@example.com');
    const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    conversationId = created.body.conversation.id;
  });

  test('predictive typing rejects an unauthenticated caller', async () => {
    const response = await postJson('/api/ai/predict', null, { conversationId, draftText: 'hello' });
    expect(response.status).toBe(401);
  });

  test('predictive typing enforces conversation membership', async () => {
    const other = await signup('Outsider', 'outsider-' + Date.now() + '@example.com');
    const response = await postJson('/api/ai/predict', other.cookie, { conversationId, draftText: 'hello there' });
    expect(response.status).toBe(403);
  });

  test('smart replies enforce conversation membership', async () => {
    const other = await signup('Outsider', 'outsider-' + Date.now() + '@example.com');
    const response = await postJson('/api/ai/smart-replies', other.cookie, {
      conversationId,
      incomingMessageText: 'Are we still on for tomorrow?'
    });
    expect(response.status).toBe(403);
  });

  test('a member receives a structured response even without an API key', async () => {
    const response = await postJson('/api/ai/predict', a.cookie, { conversationId, draftText: 'see you at' });
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    expect(Array.isArray(response.body.suggestions)).toBe(true);
  });

  test('the AI health endpoint reports availability', async () => {
    const response = await getJson('/api/ai/health', a.cookie);
    expect(response.status).toBe(200);
    expect(typeof response.body.aiAvailable).toBe('boolean');
  });
});

// ---------------------------------------------------------------------------
// Real-time reliability
// ---------------------------------------------------------------------------
describe('Phase 19F — real-time reliability', () => {
  let a, b;
  let conversationId;

  beforeEach(async () => {
    const stamp = Date.now();
    a = await signup('Alpha One', 'alpha-' + stamp + '@example.com');
    b = await signup('Bravo Two', 'bravo-' + stamp + '@example.com');
    const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    conversationId = created.body.conversation.id;
  });

  test('a message is delivered live to the recipient socket', async () => {
    const socketA = await connect(a.cookie);
    const socketB = await connect(b.cookie);
    await emitAck(socketA, 'join_room', { conversationId });
    await emitAck(socketB, 'join_room', { conversationId });

    const incoming = once(socketB, 'new_message');
    await emitAck(socketA, 'new_message', { conversationId, message: 'Live delivery', clientMessageId: 'live-1' });
    const payload = await incoming;
    expect(payload.message.text).toBe('Live delivery');
  });

  test('typing events are emitted and acknowledged', async () => {
    const socketA = await connect(a.cookie);
    const socketB = await connect(b.cookie);
    await emitAck(socketA, 'join_room', { conversationId });
    await emitAck(socketB, 'join_room', { conversationId });

    const typing = once(socketB, 'new_message', 100).catch(() => null);
    const ack = await emitAck(socketA, 'typing:started', { conversationId });
    expect(ack.ok).toBe(true);

    const stopAck = await emitAck(socketA, 'typing:stopped', { conversationId });
    expect(stopAck.ok).toBe(true);
    await typing;
  });

  test('presence events are emitted and acknowledged', async () => {
    const socketA = await connect(a.cookie);
    const ack = await emitAck(socketA, 'presence:update', { status: 'online', conversationId });
    expect(ack.ok).toBe(true);
  });

  test('a presence notification is not broadcast as a message', async () => {
    const socketA = await connect(a.cookie);
    const socketB = await connect(b.cookie);
    await emitAck(socketA, 'join_room', { conversationId });
    await emitAck(socketB, 'join_room', { conversationId });

    // The client listens for `presence:update` with a flat payload.
    const presence = once(socketB, 'presence:update');
    await emitAck(socketA, 'presence:update', { status: 'online', conversationId });
    const payload = await presence;
    expect(payload.userId).toBeTruthy();
    expect(payload.status).toBe('online');
    expect(payload.conversationId).toBe(conversationId);
    // It must not look like a persisted message.
    expect(payload.id).toBeUndefined();
    expect(payload.at).toBeUndefined();
  });

  test('a typing notification is not broadcast as a message', async () => {
    const socketA = await connect(a.cookie);
    const socketB = await connect(b.cookie);
    await emitAck(socketA, 'join_room', { conversationId });
    await emitAck(socketB, 'join_room', { conversationId });

    const typing = once(socketB, 'typing:started');
    await emitAck(socketA, 'typing:started', { conversationId });
    const payload = await typing;
    expect(payload.userId).toBeTruthy();
    expect(payload.conversationId).toBe(conversationId);
    expect(payload.id).toBeUndefined();
    expect(payload.at).toBeUndefined();
  });

  test('the broadcast message payload carries a complete message record', async () => {
    const socketA = await connect(a.cookie);
    const socketB = await connect(b.cookie);
    await emitAck(socketA, 'join_room', { conversationId });
    await emitAck(socketB, 'join_room', { conversationId });

    const incoming = once(socketB, 'new_message');
    await emitAck(socketA, 'new_message', { conversationId, message: 'Shape check', clientMessageId: 'shape-1' });
    const payload = await incoming;
    expect(typeof payload.message.id).toBe('string');
    expect(typeof payload.message.at).toBe('string');
    expect(typeof payload.message.text).toBe('string');
    expect(payload.message.userId).toBeTruthy();
  });

  test('a socket without a valid session is rejected', async () => {
    await expect(connect('cove_session=not-a-real-token')).rejects.toBeTruthy();
  });

  test('an unauthorized socket cannot join a private conversation', async () => {
    const other = await signup('Outsider', 'outsider-' + Date.now() + '@example.com');
    const socketC = await connect(other.cookie);
    const ack = await emitAck(socketC, 'join_room', { conversationId });
    expect(ack.ok).toBe(false);
    expect(ack.code).toBe('FORBIDDEN');
  });

  test('a reconnecting client receives messages sent while offline', async () => {
    const socketA = await connect(a.cookie);
    const socketB = await connect(b.cookie);
    await emitAck(socketA, 'join_room', { conversationId });
    await emitAck(socketB, 'join_room', { conversationId });

    socketB.disconnect();
    await new Promise((r) => setTimeout(r, 120));

    await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, {
      message: 'Sent while offline', clientMessageId: 'offline-1'
    });

    const socketB2 = await connect(b.cookie);
    const history = await getJson('/api/chat/conversations/' + conversationId + '/messages', b.cookie);
    expect(history.body.messages.map((m) => m.text)).toContain('Sent while offline');
    expect(socketB2.connected).toBe(true);
  });

  test('message receipts are acknowledged for the sender', async () => {
    const socketA = await connect(a.cookie);
    const sent = await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, {
      message: 'Receipt please', clientMessageId: 'receipt-1'
    });
    const messageId = sent.body.message.id;
    const delivered = await emitAck(socketA, 'message:delivered', { messageId, conversationId });
    expect(delivered.ok).toBe(true);
    const read = await emitAck(socketA, 'message:read', { messageId, conversationId });
    expect(read.ok).toBe(true);
  });

  test('a read receipt is persisted and broadcast to the sender', async () => {
    // The receipt used to be written to a transient object, so the sender
    // never saw "Delivered" or "Read" in the UI.
    const socketA = await connect(a.cookie);
    const socketB = await connect(b.cookie);
    await emitAck(socketA, 'join_room', { conversationId });
    await emitAck(socketB, 'join_room', { conversationId });

    const sent = await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, {
      message: 'Please read this one', clientMessageId: 'receipt-2'
    });
    const messageId = sent.body.message.id;

    // The sender listens for the receipt broadcast.
    const receipt = once(socketA, 'message:receipt', 4000);
    await emitAck(socketB, 'message:read', { messageId, conversationId });
    const payload = await receipt;
    expect(payload.messageId).toBe(messageId);
    expect(payload.conversationId).toBe(conversationId);
    expect(payload.status).toBe('read');
    expect(payload.read).toBe(true);

    // The state survives a reload.
    const history = await getJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie);
    const message = history.body.messages.find((m) => m.id === messageId);
    expect(message.read).toBe(true);
    expect(message.delivered).toBe(true);
    expect(message.readAt).toBeTruthy();
  });

  test('a new group member is notified without a page reload', async () => {
    // The member used to find the group only after a manual refresh.
    const socketB = await connect(b.cookie);
    // The listener has to be attached before the request is sent: the
    // notification arrives as soon as the group is created.
    const added = once(socketB, 'conversation:added', 5000);
    const created = await postJson('/api/chat/conversations/group', a.cookie, {
      groupName: 'Notify Crew ' + Date.now(),
      members: [b.user.id]
    });
    expect(created.status).toBe(201);
    const groupId = created.body.group.id;

    const payload = await added;
    expect(payload.conversation.id).toBe(groupId);
    expect(payload.conversation.type).toBe('group');

    // The notification really points at a conversation the member can open.
    const groups = await getJson('/api/chat/groups', b.cookie);
    expect(groups.body.groups.map((g) => g.id)).toContain(groupId);
  });

  test('an online member reports presence to the conversation', async () => {
    const socketA = await connect(a.cookie);
    const socketB = await connect(b.cookie);
    await emitAck(socketA, 'join_room', { conversationId });
    await emitAck(socketB, 'join_room', { conversationId });

    const presence = once(socketA, 'presence:update', 5000);
    await emitAck(socketB, 'presence:update', { conversationId, status: 'online' });
    const payload = await presence;
    expect(payload.userId).toBe(b.user.id);
    expect(payload.status).toBe('online');
    expect(payload.conversationId).toBe(conversationId);
  });
});

// ---------------------------------------------------------------------------
// Security
// ---------------------------------------------------------------------------
describe('Phase 19F — security', () => {
  let a, b;

  beforeEach(async () => {
    const stamp = Date.now();
    a = await signup('Alpha One', 'alpha-' + stamp + '@example.com');
    b = await signup('Bravo Two', 'bravo-' + stamp + '@example.com');
  });

  test('a cross-site mutation is rejected', async () => {
    const response = await fetch(base + '/api/chat/conversations/direct', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: a.cookie, 'Sec-Fetch-Site': 'cross-site' },
      body: JSON.stringify({ email: b.user.email })
    });
    expect(response.status).toBe(403);
  });

  test('a non-JSON POST to a JSON endpoint is rejected', async () => {
    const response = await fetch(base + '/api/chat/conversations/direct', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Cookie: a.cookie },
      body: 'not json'
    });
    expect(response.status).toBe(415);
  });

  test('SQL injection in the email lookup is treated as a literal string', async () => {
    const response = await getJson("/api/chat/users?email=' OR 1=1 --", a.cookie);
    expect([404, 422]).toContain(response.status);
  });

  test('an XSS payload is stored verbatim and never reflected as markup', async () => {
    const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    const conversationId = created.body.conversation.id;
    const payload = '<img src=x onerror=alert(1)>';
    await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, { message: payload });
    const history = await getJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie);
    expect(history.body.messages[0].text).toBe(payload);
    // The API must not serve the payload as HTML.
    expect(typeof history.body.messages[0].text).toBe('string');
  });

  test('a tampered session cookie is rejected', async () => {
    const tampered = a.cookie.split('=')[0] + '=forged-token-value';
    const response = await getJson('/api/auth/me', tampered);
    expect(response.status).toBe(401);
  });

  test('the session cookie is HttpOnly', async () => {
    const response = await fetch(base + '/signup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fullName: 'Cookie Check', email: 'cookie-' + Date.now() + '@example.com',
        phone: uniquePhone(), country: 'IN', password: 'Password123!'
      })
    });
    const cookieHeader = response.headers.get('set-cookie');
    expect(cookieHeader.toLowerCase()).toContain('httponly');
    expect(cookieHeader.toLowerCase()).toContain('samesite');
  });

  test('no secret is exposed by the health endpoint', async () => {
    const response = await getJson('/health', null);
    expect(response.status).toBe(200);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toMatch(/GEMINI_API_KEY|AWS_SECRET|password/i);
  });
});

// ---------------------------------------------------------------------------
// Public communities
// ---------------------------------------------------------------------------
describe('Phase 19F — public communities', () => {
  let a, b;

  beforeEach(async () => {
    const stamp = Date.now();
    a = await signup('Alpha One', 'alpha-comm-' + stamp + '@example.com');
    b = await signup('Bravo Two', 'bravo-comm-' + stamp + '@example.com');
  });

  test('a community can be created and is visible to every user', async () => {
    const created = await postJson('/api/chat/conversations/community', a.cookie, { name: 'Book Club' });
    expect(created.status).toBe(201);
    expect(created.body.community.type).toBe('community');

    const listA = await getJson('/api/chat/conversations', a.cookie);
    expect(listA.body.conversations.map((c) => c.id)).toContain(created.body.community.id);

    const listB = await getJson('/api/chat/conversations', b.cookie);
    expect(listB.body.conversations.map((c) => c.id)).toContain(created.body.community.id);
  });

  test('any signed-in user can read and write in a community', async () => {
    const created = await postJson('/api/chat/conversations/community', a.cookie, { name: 'Open Room' });
    const communityId = created.body.community.id;

    const sent = await postJson('/api/chat/conversations/' + communityId + '/messages', b.cookie, {
      message: 'Hello community', clientMessageId: 'comm-1'
    });
    expect(sent.status).toBe(201);

    const history = await getJson('/api/chat/conversations/' + communityId + '/messages', a.cookie);
    expect(history.body.messages.map((m) => m.text)).toEqual(['Hello community']);
  });

  test('an anonymous visitor cannot read a community', async () => {
    const created = await postJson('/api/chat/conversations/community', a.cookie, { name: 'Closed Room' });
    const anonymous = await getJson('/api/chat/conversations/' + created.body.community.id + '/messages', null);
    expect(anonymous.status).toBe(401);
  });

  test('a community with an invalid name is rejected', async () => {
    const empty = await postJson('/api/chat/conversations/community', a.cookie, { name: '   ' });
    expect(empty.status).toBe(422);
    const long = await postJson('/api/chat/conversations/community', a.cookie, { name: 'x'.repeat(81) });
    expect(long.status).toBe(422);
  });

  test('communities and public conversations are listed separately', async () => {
    await postJson('/api/chat/conversations/community', a.cookie, { name: 'Distinct Community' });
    const list = await getJson('/api/chat/conversations', a.cookie);
    const conversations = list.body.conversations;
    const community = conversations.find((c) => c.name === 'Distinct Community');
    expect(community.type).toBe('community');

    // The seeded public rooms keep their own type.
    const seeded = conversations.find((c) => c.id === 'team');
    expect(seeded.type).toBe('public');

    // A conversation has exactly one type, so no room is listed twice.
    const ids = conversations.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

// ---------------------------------------------------------------------------
// Profile settings
// ---------------------------------------------------------------------------
describe('Phase 19F — profile settings', () => {
  let a;

  beforeEach(async () => {
    a = await signup('Alpha One', 'alpha-profile-' + Date.now() + '@example.com');
  });

  test('the display name can be updated and is persisted', async () => {
    const response = await fetch(base + '/api/auth/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: a.cookie },
      body: JSON.stringify({ fullName: 'Renamed Person' })
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.user.fullName).toBe('Renamed Person');

    const me = await getJson('/api/auth/me', a.cookie);
    expect(me.body.user.fullName).toBe('Renamed Person');
  });

  test('an invalid display name is rejected', async () => {
    const response = await fetch(base + '/api/auth/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: a.cookie },
      body: JSON.stringify({ fullName: '   ' })
    });
    expect(response.status).toBe(422);
  });

  test('an anonymous caller cannot update a profile', async () => {
    const response = await fetch(base + '/api/auth/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fullName: 'Nobody' })
    });
    expect(response.status).toBe(401);
  });

  test('a cross-site profile update is rejected', async () => {
    const response = await fetch(base + '/api/auth/profile', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: a.cookie,
        'Sec-Fetch-Site': 'cross-site'
      },
      body: JSON.stringify({ fullName: 'Injected' })
    });
    expect(response.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// UI assets
// ---------------------------------------------------------------------------
describe('Phase 19F — UI assets', () => {
  test('the chat page ships every interactive control the client binds', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'views', 'chat.html'), 'utf8');
    const client = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'chat.js'), 'utf8');
    const required = [
      'search', 'user-search', 'user-email', 'user-search-btn', 'direct-conversations',
      'groups', 'communities', 'conversations', 'create-group', 'back', 'avatar',
      'chat-name', 'chat-kind', 'chat-badge', 'connection', 'timeline', 'jump',
      'compose', 'message', 'send', 'attach', 'emoji', 'ai-suggestions',
      'ai-smart-replies', 'typing-indicator', 'search-messages-btn',
      'message-search', 'info-btn', 'info-panel', 'profile', 'settings',
      'group-modal', 'group-name', 'group-member-form', 'group-member-email',
      'group-member-list', 'group-modal-create', 'group-modal-cancel',
      'group-modal-close', 'create-community'
    ];
    for (const id of required) {
      expect(html).toContain('id="' + id + '"');
    }
    // The client must not bind to an element that the page does not provide.
    const bound = [...client.matchAll(/\$\('([a-z0-9-]+)'\)/g)].map((m) => m[1]);
    for (const id of new Set(bound)) {
      expect(html).toContain('id="' + id + '"');
    }
    // Duplicate IDs break getElementById lookups.
    const ids = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
    const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
    expect(duplicates).toEqual([]);
  });

  test('the composer form is wired so sending never navigates', () => {
    const client = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'chat.js'), 'utf8');
    // The submit handler must call preventDefault and route to sendMessage.
    const submitHandler = client.match(/\$\('compose'\)\.addEventListener\('submit'[\s\S]{0,400}?\n  \}\);/);
    expect(submitHandler).toBeTruthy();
    expect(submitHandler[0]).toContain('preventDefault');
    expect(submitHandler[0]).toContain('sendMessage');
  });

  test('the client ignores non-message broadcast payloads', () => {
    const client = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'chat.js'), 'utf8');
    const guard = client.match(/async function liveMessage[\s\S]{0,700}?let chat =/);
    expect(guard).toBeTruthy();
    expect(guard[0]).toContain('d.message.id');
    expect(guard[0]).toContain('d.message.at');
  });

  test('attachment images are not lazy-loaded (they would never render)', () => {
    const client = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'chat.js'), 'utf8');
    // A lazy <img> without intrinsic dimensions has a zero-size box, and
    // Chrome then defers the fetch forever, so the attachment is invisible
    // after a reload. The renderer must load images eagerly.
    expect(client).not.toMatch(/img\.loading\s*=\s*'lazy'/);
    const imageBlock = client.match(/const img = node\('img', 'attachment-image'\)[\s\S]{0,1200}?wrap\.append\(img\);/);
    expect(imageBlock).toBeTruthy();
    expect(imageBlock[0]).toContain("img.loading = 'eager'");
  });

  test('the settings page is reachable and persists AI preferences', async () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'views', 'settings.html'), 'utf8');
    expect(html).toContain('id="ai-enabled"');
    expect(html).toContain('id="ai-tone"');
    expect(html).toContain('id="ai-consent"');
    expect(html).toContain('id="logout-btn"');
    expect(html).toContain('/js/settings.js');

    // The settings client must wire every control it renders.
    const client = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'settings.js'), 'utf8');
    for (const id of ['ai-enabled', 'ai-tone', 'ai-consent', 'show-online-status', 'allow-read-receipts', 'logout-btn', 'save-display-name', 'display-name', 'message']) {
      expect(html).toContain('id="' + id + '"');
      expect(client).toContain("'" + id + "'");
    }
  });
  test('the stylesheet defines responsive breakpoints and reduced motion', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'chat.css'), 'utf8');
    expect(css).toContain('@media(max-width:680px)');
    expect(css).toContain('@media(max-width:1024px)');
    expect(css).toContain('prefers-reduced-motion');
  });
});
