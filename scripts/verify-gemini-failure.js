'use strict';
/**
 * Phase 19G — verifies that Cove keeps working when Gemini fails.
 *
 * Run against a server that was started with a deliberately broken Gemini
 * model. The AI endpoints must degrade quietly (no suggestions, no crash)
 * while messaging, media and sockets keep working.
 *
 * Usage: node scripts/verify-gemini-failure.js [baseUrl]
 */
const base = process.argv[2] || 'http://127.0.0.1:3112';
const { io: createClient } = require('socket.io-client');

function uniquePhone() {
  return '9' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
}

async function signup(name, email) {
  const response = await fetch(base + '/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: name, email, phone: uniquePhone(), country: 'IN', password: 'Password123!'
    })
  });
  if (response.status !== 201) throw new Error('signup failed: ' + response.status);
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
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function emitAck(socket, event, payload, timeout = 5000) {
  return new Promise((resolve, reject) => {
    socket.timeout(timeout).emit(event, payload, (err, response) => {
      if (err) return reject(err);
      resolve(response);
    });
  });
}

const report = { base, checks: [], ok: true };

function check(name, passed, detail) {
  report.checks.push({ name, passed, detail });
  if (!passed) report.ok = false;
}

(async () => {
  const stamp = Date.now();
  const a = await signup('Alpha One', 'alpha-fail-' + stamp + '@example.com');
  const b = await signup('Bravo Two', 'bravo-fail-' + stamp + '@example.com');

  // The server is still alive and the health endpoint still answers.
  const health = await fetch(base + '/api/ai/health', { headers: { Cookie: a.cookie } });
  const healthBody = await health.json();
  check('health endpoint answers while Gemini is broken', health.status === 200, healthBody);

  // AI requests fail quietly.
  const conversationResponse = await fetch(base + '/api/chat/conversations/direct', {
    method: 'POST',
    headers: { Cookie: a.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: b.user.email })
  });
  const conversationId = (await conversationResponse.json()).conversation.id;

  const predict = await fetch(base + '/api/ai/predict', {
    method: 'POST',
    headers: { Cookie: a.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId, draftText: 'are we still on' })
  });
  const predictBody = await predict.json();
  check('predictive typing returns 200 with no suggestions', predict.status === 200 && Array.isArray(predictBody.suggestions), predictBody);

  const replies = await fetch(base + '/api/ai/smart-replies', {
    method: 'POST',
    headers: { Cookie: a.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ conversationId, incomingMessageText: 'Are we still on for tomorrow?' })
  });
  const repliesBody = await replies.json();
  check('smart replies return 200 with no replies', replies.status === 200 && Array.isArray(repliesBody.replies), repliesBody);

  // Messaging keeps working over REST...
  const sent = await fetch(base + '/api/chat/conversations/' + conversationId + '/messages', {
    method: 'POST',
    headers: { Cookie: a.cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'Messaging still works without Gemini.' })
  });
  const sentBody = await sent.json();
  check('REST message send succeeds', sent.status === 201 && Boolean(sentBody.message && sentBody.message.id), sentBody);

  // ...and over the realtime socket.
  const socketA = await connect(a.cookie);
  const socketB = await connect(b.cookie);
  await emitAck(socketA, 'join_room', { conversationId });
  await emitAck(socketB, 'join_room', { conversationId });
  const delivered = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no live delivery')), 6000);
    socketB.once('new_message', (payload) => { clearTimeout(timer); resolve(payload); });
  });
  await emitAck(socketA, 'new_message', {
    conversationId,
    message: 'Realtime still works.',
    clientMessageId: 'fail-' + stamp
  });
  let livePayload = null;
  try {
    livePayload = await delivered;
  } catch (error) {
    livePayload = { error: error.message };
  }
  check('live socket delivery still works', Boolean(livePayload && livePayload.message && livePayload.message.text), livePayload);

  socketA.disconnect();
  socketB.disconnect();

  // History is intact.
  const history = await fetch(base + '/api/chat/conversations/' + conversationId + '/messages', {
    headers: { Cookie: a.cookie }
  });
  const historyBody = await history.json();
  check('history still readable', history.status === 200 && historyBody.messages.length >= 2, {
    status: history.status,
    count: (historyBody.messages || []).length
  });

  // The application health endpoint is unaffected.
  const appHealth = await fetch(base + '/health');
  const appHealthBody = await appHealth.json();
  check('application health is still ok', appHealth.status === 200 && appHealthBody.status === 'ok', appHealthBody);

  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
})().catch((error) => {
  console.log(JSON.stringify({ fatal: error.message, report }, null, 2));
  process.exit(1);
});
