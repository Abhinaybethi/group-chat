'use strict';
/**
 * Phase 19G — live Gemini integration verification.
 *
 * Drives the running Cove server through its real HTTP API and records what
 * Gemini actually returned, together with the real end-to-end latency of
 * every AI request. Nothing is mocked: the server talks to the live Gemini
 * API using the key loaded from the local `.env`.
 *
 * Usage: node scripts/verify-gemini-live.js [baseUrl] [--out report.json] [--pace ms]
 */
const fs = require('node:fs');
const base = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'http://127.0.0.1:3111';
const outIndex = process.argv.indexOf('--out');
const outFile = outIndex !== -1 ? process.argv[outIndex + 1] : null;
const paceIndex = process.argv.indexOf('--pace');
const pace = paceIndex !== -1 ? Number.parseInt(process.argv[paceIndex + 1], 10) || 0 : 0;

/** Pause between AI calls so the upstream is not hit in one burst. */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
  if (response.status !== 201) throw new Error('signup failed: ' + response.status);
  const body = await response.json();
  return { cookie: response.headers.get('set-cookie').split(';')[0], user: body.user };
}

async function getJson(url, cookie) {
  const response = await fetch(base + url, { headers: cookie ? { Cookie: cookie } : {} });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function postJson(url, cookie, payload) {
  const response = await fetch(base + url, {
    method: 'POST',
    headers: { Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {})
  });
  return { status: response.status, body: await response.json().catch(() => null) };
}

async function sendMessage(cookie, conversationId, message) {
  return postJson('/api/chat/conversations/' + conversationId + '/messages', cookie, { message });
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

const report = {
  base,
  health: null,
  predictive: [],
  smartReplies: [],
  tone: [],
  messaging: null,
  errors: []
};

(async () => {
  const stamp = Date.now();
  const a = await signup('Alpha One', 'alpha-live-' + stamp + '@example.com');
  const b = await signup('Bravo Two', 'bravo-live-' + stamp + '@example.com');

  // ---------------------------------------------------------------- health
  const health = await getJson('/api/ai/health', a.cookie);
  report.health = health.body;

  // ------------------------------------------------------------ conversation
  const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
  const conversationId = created.body.conversation.id;

  // Seed the conversation so Gemini has real context to work with.
  await sendMessage(b.cookie, conversationId, 'Hey, are we still meeting for the project review tomorrow at 4pm?');
  await sendMessage(a.cookie, conversationId, 'Yes, 4pm works for me. I will bring the updated release notes.');

  // ------------------------------------------------------- predictive typing
  const drafts = [
    'see you at',
    'I will bring the',
    'sounds good let me',
    'can you send me the',
    'thanks for the update'
  ];
  for (const draft of drafts) {
    if (pace) await sleep(pace);
    const t0 = Date.now();
    const response = await postJson('/api/ai/predict', a.cookie, { conversationId, draftText: draft, tone: 'auto' });
    const latency = Date.now() - t0;
    report.predictive.push({
      draft,
      tone: 'auto',
      status: response.status,
      latency_ms: latency,
      suggestions: response.body.suggestions,
      wordCounts: (response.body.suggestions || []).map((s) => s.trim().split(/\s+/).length)
    });
    if (response.status !== 200) report.errors.push('predict ' + draft + ' -> ' + response.status);
  }

  // ----------------------------------------------------------- smart replies
  const incoming = [
    'Are we still on for tomorrow?',
    'The client moved the deadline to Friday.',
    'Can you review my pull request today?',
    'I will be ten minutes late, traffic.',
    'Did you receive the invoice I sent?'
  ];
  for (const text of incoming) {
    if (pace) await sleep(pace);
    const t0 = Date.now();
    const response = await postJson('/api/ai/smart-replies', a.cookie, {
      conversationId,
      incomingMessageText: text,
      tone: 'auto'
    });
    const latency = Date.now() - t0;
    report.smartReplies.push({
      incoming: text,
      tone: 'auto',
      status: response.status,
      latency_ms: latency,
      replies: response.body.replies,
      wordCounts: (response.body.replies || []).map((s) => s.trim().split(/\s+/).length)
    });
    if (response.status !== 200) report.errors.push('smart-replies ' + text + ' -> ' + response.status);
  }

  // ------------------------------------------------------------ tone control
  const toneDraft = 'I will bring the';
  for (const tone of ['professional', 'casual', 'friendly', 'emoji-friendly']) {
    if (pace) await sleep(pace);
    const t0 = Date.now();
    const response = await postJson('/api/ai/predict', b.cookie, { conversationId, draftText: toneDraft, tone });
    report.tone.push({
      tone,
      status: response.status,
      latency_ms: Date.now() - t0,
      suggestions: response.body.suggestions
    });
    if (response.status !== 200) report.errors.push('tone ' + tone + ' -> ' + response.status);
  }

  // ------------------------------------------- normal messaging still works
  const sent = await sendMessage(a.cookie, conversationId, 'Release notes are ready for review.');
  const history = await getJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie);
  report.messaging = {
    send_status: sent.status,
    message_persisted: Boolean(sent.body && sent.body.message && sent.body.message.id),
    history_status: history.status,
    history_count: (history.body.messages || []).length,
    last_text: (history.body.messages || []).slice(-1)[0]?.text || null
  };

  // ------------------------------------------------------------- aggregates
  const predictLatencies = report.predictive.map((r) => r.latency_ms);
  const replyLatencies = report.smartReplies.map((r) => r.latency_ms);
  const all = predictLatencies.concat(replyLatencies);
  report.latency = {
    predictive_min: Math.min(...predictLatencies),
    predictive_max: Math.max(...predictLatencies),
    predictive_p50: percentile(predictLatencies, 50),
    smart_replies_min: Math.min(...replyLatencies),
    smart_replies_max: Math.max(...replyLatencies),
    smart_replies_p50: percentile(replyLatencies, 50),
    overall_p50: percentile(all, 50),
    overall_p95: percentile(all, 95),
    overall_max: Math.max(...all)
  };
  report.distinctness = {
    unique_predictive_suggestion_sets: new Set(report.predictive.map((r) => JSON.stringify(r.suggestions))).size,
    total_predictive_requests: report.predictive.length,
    unique_reply_sets: new Set(report.smartReplies.map((r) => JSON.stringify(r.replies))).size,
    total_reply_requests: report.smartReplies.length
  };

  const serialized = JSON.stringify(report, null, 2);
  // The report is written directly by Node: piping stdout through a shell
  // re-encodes the output and corrupts multi-byte characters such as emoji.
  if (outFile) fs.writeFileSync(outFile, serialized, 'utf8');
  console.log(serialized);
})().catch((error) => {
  const serialized = JSON.stringify({ fatal: error.message, report }, null, 2);
  if (outFile) fs.writeFileSync(outFile, serialized, 'utf8');
  console.log(serialized);
  process.exit(1);
});
