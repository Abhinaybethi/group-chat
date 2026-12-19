'use strict';
/**
 * Phase 19G — final local release verification.
 *
 * These tests cover the gaps closed in phase 19G:
 *  - dotenv-style environment loading (no external dependency)
 *  - the Gemini model configuration and the AI kill switch
 *  - the chat archive job: retention window, composite pagination cursor,
 *    transactional safety, idempotency, archived media access and the
 *    conversation-membership boundary.
 *
 * The archive suite runs against an isolated on-disk SQLite database so a
 * second connection can backdate messages and inject write failures exactly
 * like a scheduled job would encounter them.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const REPO_ROOT = path.join(__dirname, '..');
const MEDIA_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'cove-release-media-'));
process.env.LOCAL_MEDIA_ROOT = MEDIA_ROOT;

const { createApp } = require('../src/app');
const { createStore } = require('../src/db/store');
const { loadEnv, parseEnvFile } = require('../src/config/env');
const geminiService = require('../src/services/gemini.service');
const aiSuggestions = require('../src/services/aiSuggestions.service');

const PNG_1x1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let app;
let server;
let store;
let base;
let tmpDir;
let dbFile;
let stamp = 0;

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

/** Run a statement against a second connection to the same database file. */
function withRawDb(fn) {
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA busy_timeout = 5000;');
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Rewrite the creation time of one message so it can be aged past the window. */
function setCreatedAt(messageId, iso) {
  withRawDb((db) => {
    db.prepare('UPDATE messages SET created_at = ? WHERE id = ?').run(iso, messageId);
  });
}

/** Count rows in a table through an independent connection. */
function countRows(table) {
  return withRawDb((db) => db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n);
}

/** Insert a message with an explicit id and creation time. */
function insertMessage({ id, userId, conversationId, text, createdAt, messageType = 'text' }) {
  withRawDb((db) => {
    db.prepare(
      'INSERT INTO messages (id, user_id, conversation_id, message, created_at, message_type) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, userId, conversationId, text, createdAt, messageType);
  });
}

const HOUR = 3600 * 1000;

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cove-release-'));
  dbFile = path.join(tmpDir, 'archive-test.sqlite');
  store = createStore(dbFile);
  app = createApp({ store });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});

afterEach(async () => {
  if (server && typeof server.closeAllConnections === 'function') server.closeAllConnections();
  if (server) await new Promise((resolve) => server.close(resolve));
  if (store) store.close();
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.AI_SUGGESTIONS_ENABLED;
  geminiService.shutdownAI();
});

// ---------------------------------------------------------------------------
// Environment configuration
// ---------------------------------------------------------------------------
describe('Phase 19G — environment configuration', () => {
  test('a dotenv file is parsed with comments, quotes and blank lines', () => {
    const parsed = parseEnvFile([
      '# a comment',
      '',
      'PORT=3111',
      'HOST="127.0.0.1"',
      "NAME='Cove'",
      'EMPTY=',
      'not-a-variable',
      'INVALID-KEY=1'
    ].join('\n'));

    expect(parsed.PORT).toBe('3111');
    expect(parsed.HOST).toBe('127.0.0.1');
    expect(parsed.NAME).toBe('Cove');
    expect(parsed.EMPTY).toBe('');
    expect(parsed['not-a-variable']).toBeUndefined();
    expect(parsed['INVALID-KEY']).toBeUndefined();
  });

  test('loadEnv applies a file without overriding variables already exported', () => {
    const file = path.join(tmpDir, 'sample.env');
    fs.writeFileSync(file, 'COVE_TEST_NEW=from_file\nCOVE_TEST_EXISTING=from_file\n');
    process.env.COVE_TEST_EXISTING = 'from_shell';
    delete process.env.COVE_TEST_NEW;

    const result = loadEnv({ file });
    expect(result.loaded).toBe(true);
    expect(process.env.COVE_TEST_NEW).toBe('from_file');
    // A real environment variable always wins over the file.
    expect(process.env.COVE_TEST_EXISTING).toBe('from_shell');

    delete process.env.COVE_TEST_NEW;
    delete process.env.COVE_TEST_EXISTING;
  });

  test('loadEnv reports a missing file instead of throwing', () => {
    const result = loadEnv({ file: path.join(tmpDir, 'absent.env') });
    expect(result.loaded).toBe(false);
    expect(result.reason).toBe('MISSING');
  });

  test('the repository keeps .env out of Git and ships no key in .env.example', () => {
    const gitignore = fs.readFileSync(path.join(REPO_ROOT, '.gitignore'), 'utf8');
    expect(gitignore.split(/\r?\n/).some((line) => line.trim() === '.env')).toBe(true);

    const example = fs.readFileSync(path.join(REPO_ROOT, '.env.example'), 'utf8');
    const keyLine = (example.match(/^\s*GEMINI_API_KEY\s*=\s*(.*)$/m) || [])[1] || '';
    expect(keyLine.trim()).toBe('your-gemini-api-key-here');
    // No value that looks like a real credential may remain in the template.
    expect(example).not.toMatch(/AIza[0-9A-Za-z_-]{10,}/);
    expect(example).not.toMatch(/AQ\.[0-9A-Za-z_-]{20,}/);
  });
});

// ---------------------------------------------------------------------------
// Gemini configuration
// ---------------------------------------------------------------------------
describe('Phase 19G — Gemini configuration', () => {
  test('the default model is one of the currently supported Gemini models', () => {
    // Models that have been retired for new API keys and now answer 404.
    const retired = ['gemini-2.0-flash', 'gemini-1.5-flash', 'gemini-1.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
    expect(retired).not.toContain(geminiService.DEFAULT_MODEL);
    expect(geminiService.DEFAULT_MODEL).toBe('gemini-3.5-flash-lite');
  });

  test('the configured model overrides the default', () => {
    geminiService.initializeAI('test-key-not-used', 'gemini-3.1-flash-lite');
    expect(geminiService.getModel()).toBe('gemini-3.1-flash-lite');
    expect(geminiService.isAvailable()).toBe(true);
  });

  test('the AI health endpoint reports availability, model and switch state', async () => {
    const user = await signup('Alpha One', 'alpha-health-' + Date.now() + '@example.com');
    const response = await getJson('/api/ai/health', user.cookie);
    expect(response.status).toBe(200);
    expect(typeof response.body.aiAvailable).toBe('boolean');
    expect(response.body.enabled).toBe(true);
    expect(response.body.model).toBe(geminiService.DEFAULT_MODEL);
    // Without a configured key the model cannot be checked.
    expect(response.body.modelSupported).toBeNull();
    expect(response.body.modelCheckError).toBe('NOT_CONFIGURED');
  });

  test('the AI suggestion switch can disable the feature server-side', async () => {
    const user = await signup('Alpha One', 'alpha-switch-' + Date.now() + '@example.com');
    const other = await signup('Bravo Two', 'bravo-switch-' + Date.now() + '@example.com');
    const created = await postJson('/api/chat/conversations/direct', user.cookie, { email: other.user.email });
    const conversationId = created.body.conversation.id;

    process.env.AI_SUGGESTIONS_ENABLED = 'false';
    expect(aiSuggestions.isEnabled()).toBe(false);

    const response = await postJson('/api/ai/predict', user.cookie, {
      conversationId,
      draftText: 'are we still on'
    });
    expect(response.status).toBe(200);
    expect(response.body.suggestions).toEqual([]);
  });

  test('natural contractions survive the output filter', () => {
    // Apostrophes are ordinary English. Dropping them used to discard valid
    // replies such as "Sure, I'll take a look at it."
    const replies = geminiService.sanitizeReplies([
      "Sure, I'll take a look at it.",
      'I can review it this afternoon.',
      'Delete everything from the database'
    ]);
    expect(replies).toHaveLength(2);
    expect(replies[0]).toBe("Sure, I'll take a look at it.");

    const suggestions = geminiService.sanitizeSuggestions([
      "the release notes",
      '5 pm',
      'one two three four five six seven',
      ', see you tomorrow'
    ]);
    expect(suggestions).toEqual(['the release notes', '5 pm', 'see you tomorrow']);

    // Angle brackets and ampersands are still rejected.
    expect(geminiService.sanitizeSuggestions(['<script>alert(1)</script>'])).toEqual([]);
    expect(geminiService.sanitizeReplies(['Tom & Jerry'])).toEqual([]);
  });

  test('only transient upstream failures are retried', () => {
    // Gemini regularly answers 429/503 or queues a request past the client
    // timeout while a model tier is under load. Those are worth one retry.
    expect(geminiService.isTransientError(new Error('This operation was aborted'))).toBe(true);
    expect(geminiService.isTransientError(new Error('{"error":{"code":503,"status":"UNAVAILABLE"}}'))).toBe(true);
    expect(geminiService.isTransientError(new Error('Resource exhausted'))).toBe(true);
    expect(geminiService.isTransientError(new Error('high demand'))).toBe(true);

    // A bad key or a malformed request must fail immediately.
    expect(geminiService.isTransientError(new Error('API key not valid'))).toBe(false);
    expect(geminiService.isTransientError(new Error('Invalid argument'))).toBe(false);
    expect(geminiService.isTransientError(new Error(''))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Chat archive
// ---------------------------------------------------------------------------
describe('Phase 19G — chat archive', () => {
  let a;
  let b;
  let outsider;
  let conversationId;

  beforeEach(async () => {
    const suffix = Date.now() + '-' + (stamp += 1);
    a = await signup('Alpha One', 'alpha-' + suffix + '@example.com');
    b = await signup('Bravo Two', 'bravo-' + suffix + '@example.com');
    outsider = await signup('Outsider', 'outsider-' + suffix + '@example.com');
    const created = await postJson('/api/chat/conversations/direct', a.cookie, { email: b.user.email });
    conversationId = created.body.conversation.id;
  });

  test('messages older than the retention window are archived, recent ones stay active', async () => {
    const old = await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, { message: 'old news' });
    const recent = await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, { message: 'fresh news' });
    expect(old.status).toBe(201);
    expect(recent.status).toBe(201);

    setCreatedAt(old.body.message.id, new Date(Date.now() - 25 * HOUR).toISOString());

    const result = store.archiveElapsedMessages({ retentionHours: 24, batchSize: 100 });
    expect(result.archivedCount).toBe(1);
    expect(result.deletedCount).toBe(1);

    const active = store.listMessages(conversationId);
    expect(active.map((m) => m.text)).toEqual(['fresh news']);

    const archived = store.listArchivedMessages(conversationId, { limit: 50 });
    expect(archived.messages.map((m) => m.text)).toEqual(['old news']);
    expect(archived.messages[0].sender).toBe('Alpha One');
  });

  test('the composite cursor never skips a row whose id sorts before the previous row', async () => {
    // The first row has the largest id but the earliest timestamp. A cursor
    // that only tracked the id would skip the second row forever.
    insertMessage({
      id: 'ffffffff-ffff-4fff-bfff-ffffffffffff',
      userId: a.user.id,
      conversationId,
      text: 'first by time',
      createdAt: new Date(Date.now() - 30 * HOUR).toISOString()
    });
    insertMessage({
      id: '00000000-0000-4000-8000-000000000000',
      userId: a.user.id,
      conversationId,
      text: 'second by time',
      createdAt: new Date(Date.now() - 29 * HOUR).toISOString()
    });

    const result = store.archiveElapsedMessages({ retentionHours: 24, batchSize: 1 });
    expect(result.archivedCount).toBe(2);

    const archived = store.listArchivedMessages(conversationId, { limit: 50 });
    expect(archived.messages.map((m) => m.text)).toEqual(['first by time', 'second by time']);
    expect(store.listMessages(conversationId)).toHaveLength(0);
  });

  test('archived messages are readable through the archive endpoint', async () => {
    const old = await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, { message: 'archived hello' });
    setCreatedAt(old.body.message.id, new Date(Date.now() - 48 * HOUR).toISOString());
    store.archiveElapsedMessages({ retentionHours: 24, batchSize: 100 });

    const response = await getJson('/api/chat/conversations/' + conversationId + '/archived-messages', a.cookie);
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    expect(response.body.count).toBe(1);
    expect(response.body.messages[0].text).toBe('archived hello');
    expect(response.body.messages[0].messageType).toBe('text');
    expect(response.body.total).toBe(1);

    // The other participant sees the same archive.
    const asB = await getJson('/api/chat/conversations/' + conversationId + '/archived-messages', b.cookie);
    expect(asB.status).toBe(200);
    expect(asB.body.messages[0].text).toBe('archived hello');
  });

  test('archived multimedia stays reachable', async () => {
    const uploaded = await uploadFile(a.cookie, conversationId, 'pixel.png', 'image/png', PNG_1x1);
    expect(uploaded.status).toBe(201);
    const messageId = uploaded.body.message.id;

    setCreatedAt(messageId, new Date(Date.now() - 48 * HOUR).toISOString());
    store.archiveElapsedMessages({ retentionHours: 24, batchSize: 100 });

    const urlResponse = await getJson('/api/chat/conversations/' + conversationId + '/media/' + messageId + '/url', a.cookie);
    expect(urlResponse.status).toBe(200);
    expect(urlResponse.body.signedUrl).toBeTruthy();
    expect(urlResponse.body.attachment.s3ObjectKey).toBeTruthy();

    const bytes = await fetch(base + urlResponse.body.signedUrl, { headers: { Cookie: a.cookie } });
    expect(bytes.status).toBe(200);
    const buffer = Buffer.from(await bytes.arrayBuffer());
    expect(buffer.equals(PNG_1x1)).toBe(true);
  });

  test('pagination preserves chronological ordering', async () => {
    const texts = ['one', 'two', 'three', 'four', 'five'];
    for (let i = 0; i < texts.length; i += 1) {
      const created = await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, { message: texts[i] });
      setCreatedAt(created.body.message.id, new Date(Date.now() - (40 - i) * HOUR).toISOString());
    }
    store.archiveElapsedMessages({ retentionHours: 24, batchSize: 100 });

    const first = await getJson('/api/chat/conversations/' + conversationId + '/archived-messages?limit=2', a.cookie);
    expect(first.status).toBe(200);
    expect(first.body.messages.map((m) => m.text)).toEqual(['four', 'five']);
    expect(first.body.hasMore).toBe(true);
    expect(first.body.total).toBe(5);

    const cursor = first.body.messages[0];
    const second = await getJson(
      '/api/chat/conversations/' + conversationId + '/archived-messages?limit=2'
      + '&beforeCreatedAt=' + encodeURIComponent(cursor.at) + '&beforeId=' + encodeURIComponent(cursor.id),
      a.cookie
    );
    expect(second.status).toBe(200);
    expect(second.body.messages.map((m) => m.text)).toEqual(['two', 'three']);

    const third = await getJson(
      '/api/chat/conversations/' + conversationId + '/archived-messages?limit=2'
      + '&beforeCreatedAt=' + encodeURIComponent(second.body.messages[0].at)
      + '&beforeId=' + encodeURIComponent(second.body.messages[0].id),
      a.cookie
    );
    expect(third.body.messages.map((m) => m.text)).toEqual(['one']);
    expect(third.body.hasMore).toBe(false);
  });

  test('a failed transaction leaves every message in place', async () => {
    const created = await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, { message: 'must survive' });
    setCreatedAt(created.body.message.id, new Date(Date.now() - 30 * HOUR).toISOString());

    // Force the archive insert to fail halfway through the transaction.
    withRawDb((db) => {
      db.exec("CREATE TRIGGER force_archive_failure BEFORE INSERT ON ArchivedChat BEGIN SELECT RAISE(ABORT, 'forced failure'); END;");
    });

    expect(() => store.archiveElapsedMessages({ retentionHours: 24, batchSize: 100 })).toThrow();

    // Nothing was removed and nothing was archived.
    expect(countRows('messages')).toBe(1);
    expect(countRows('ArchivedChat')).toBe(0);
    expect(store.listMessages(conversationId).map((m) => m.text)).toEqual(['must survive']);

    withRawDb((db) => db.exec('DROP TRIGGER force_archive_failure;'));
  });

  test('repeated archival never duplicates a record', async () => {
    const created = await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, { message: 'only once' });
    setCreatedAt(created.body.message.id, new Date(Date.now() - 30 * HOUR).toISOString());

    const first = store.archiveElapsedMessages({ retentionHours: 24, batchSize: 100 });
    expect(first.archivedCount).toBe(1);

    const second = store.archiveElapsedMessages({ retentionHours: 24, batchSize: 100 });
    expect(second.archivedCount).toBe(0);
    expect(second.skippedCount).toBe(0);

    expect(countRows('ArchivedChat')).toBe(1);
    expect(store.listArchivedMessages(conversationId, { limit: 50 }).messages).toHaveLength(1);

    // A message that is present in both tables is de-duplicated, not copied.
    insertMessage({
      id: created.body.message.id,
      userId: a.user.id,
      conversationId,
      text: 'only once',
      createdAt: new Date(Date.now() - 30 * HOUR).toISOString()
    });
    const third = store.archiveElapsedMessages({ retentionHours: 24, batchSize: 100 });
    expect(third.archivedCount).toBe(0);
    expect(third.skippedCount).toBe(1);
    expect(countRows('ArchivedChat')).toBe(1);
    expect(countRows('messages')).toBe(0);
  });

  test('conversation membership is enforced on the archive endpoint', async () => {
    const created = await postJson('/api/chat/conversations/' + conversationId + '/messages', a.cookie, { message: 'private' });
    setCreatedAt(created.body.message.id, new Date(Date.now() - 30 * HOUR).toISOString());
    store.archiveElapsedMessages({ retentionHours: 24, batchSize: 100 });

    const denied = await getJson('/api/chat/conversations/' + conversationId + '/archived-messages', outsider.cookie);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe('FORBIDDEN');

    const anonymous = await getJson('/api/chat/conversations/' + conversationId + '/archived-messages', null);
    expect(anonymous.status).toBe(401);

    const missing = await getJson('/api/chat/conversations/does-not-exist/archived-messages', a.cookie);
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('CHAT_NOT_FOUND');
  });

  test('archived media URLs are refused to non-members', async () => {
    const uploaded = await uploadFile(a.cookie, conversationId, 'secret.png', 'image/png', PNG_1x1);
    setCreatedAt(uploaded.body.message.id, new Date(Date.now() - 30 * HOUR).toISOString());
    store.archiveElapsedMessages({ retentionHours: 24, batchSize: 100 });

    const denied = await getJson(
      '/api/chat/conversations/' + conversationId + '/media/' + uploaded.body.message.id + '/url',
      outsider.cookie
    );
    expect(denied.status).toBe(403);
  });
});

afterAll(() => {
  fs.rmSync(MEDIA_ROOT, { recursive: true, force: true });
});
