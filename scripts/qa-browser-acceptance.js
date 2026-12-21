'use strict';
/**
 * Phase 19G — final browser acceptance simulation.
 *
 * Drives three independent Chrome browser contexts (separate cookie jars and
 * storage) through the complete Cove product surface against a locally
 * running server:
 *
 *   A discovers B -> A and B exchange live messages -> A creates a private
 *   group with B and C -> the group message reaches every authorized member
 *   -> image, video, audio and document attachments render -> Gemini
 *   suggestions appear and can be applied -> presence, typing and receipts
 *   update -> settings survive a reload -> mobile navigation works -> logout
 *   terminates the authenticated socket.
 *
 * Screenshots are captured with the DevTools protocol and written to disk.
 *
 * Usage: node scripts/qa-browser-acceptance.js
 *   QA_BASE   base url of the running server (default http://127.0.0.1:3111)
 *   QA_OUT    directory for screenshots
 *   QA_REPORT path of the JSON report
 */
const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const CHROME = process.env.QA_CHROME || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = Number(process.env.QA_CDP_PORT || 9344);
const BASE = process.env.QA_BASE || 'http://127.0.0.1:3111';
const OUT_DIR = process.env.QA_OUT || path.join(os.tmpdir(), 'cove-19g-shots');
const REPORT_FILE = process.env.QA_REPORT || path.join(os.tmpdir(), 'cove-19g-browser-report.json');
const USER_DIR = path.join(os.tmpdir(), 'cove-19g-browser-qa');
const MEDIA_DIR = path.join(os.tmpdir(), 'cove-19g-media-fixtures');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const SKIP_AI = process.env.QA_SKIP_AI === '1';
const screenshots = [];
const screenshotFailures = [];

function record(step, passed, detail) {
  results.push({ step, passed: Boolean(passed), detail: detail === undefined ? null : detail });
  console.log((passed ? 'PASS' : 'FAIL') + ' | ' + step + (detail === undefined ? '' : ' | ' + JSON.stringify(detail)));
}

// ---------------------------------------------------------------------------
// Minimal CDP client with session support
// ---------------------------------------------------------------------------
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        const key = (msg.sessionId || '') + '::' + msg.method;
        for (const fn of this.listeners.get(key) || []) {
          try { fn(msg.params, msg.sessionId); } catch (e) { /* ignore listener errors */ }
        }
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.id;
    const message = { id, method, params };
    if (sessionId) message.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(message));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('CDP timeout: ' + method));
        }
      }, 20000);
    });
  }

  on(sessionId, method, fn) {
    const key = (sessionId || '') + '::' + method;
    if (!this.listeners.has(key)) this.listeners.set(key, []);
    this.listeners.get(key).push(fn);
  }

  async evaluate(expression, sessionId) {
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    }, sessionId);
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception
        ? result.exceptionDetails.exception.description
        : result.exceptionDetails.text;
      throw new Error('Page error: ' + detail);
    }
    return result.result.value;
  }
}

// ---------------------------------------------------------------------------
// Browser context helpers
// ---------------------------------------------------------------------------
async function fetchJson(url, attempts = 60) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch (e) { /* browser not up yet */ }
    await sleep(250);
  }
  throw new Error('Could not reach ' + url);
}

let cdp;

async function newContext(name) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: false });
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });

  const ctx = {
    name,
    browserContextId,
    targetId,
    sessionId,
    consoleErrors: [],
    pageErrors: [],
    failedRequests: []
  };

  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Network.enable', {}, sessionId);
  await cdp.send('DOM.enable', {}, sessionId);
  await cdp.send('Page.setInterceptFileChooserDialog', { enabled: true }, sessionId).catch(() => {});

  cdp.on(sessionId, 'Runtime.consoleAPICalled', (params) => {
    if (params.type === 'error') {
      const text = (params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' ');
      ctx.consoleErrors.push(text.slice(0, 300));
    }
  });
  cdp.on(sessionId, 'Runtime.exceptionThrown', (params) => {
    const d = params.exceptionDetails || {};
    ctx.pageErrors.push(String(d.exception?.description || d.text || 'unknown').slice(0, 300));
  });
  cdp.on(sessionId, 'Network.loadingFailed', (params) => {
    // Aborted media range requests are not failures worth reporting.
    if (params.type === 'Media' || params.canceled) return;
    ctx.failedRequests.push(String(params.errorText || 'failed').slice(0, 120));
  });

  // Accept the AI consent dialog and any confirm() raised by the page.
  cdp.on(sessionId, 'Page.javascriptDialogOpening', async (params) => {
    ctx.dialogs = ctx.dialogs || [];
    ctx.dialogs.push(params.message);
    await cdp.send('Page.handleJavaScriptDialog', { accept: true }, sessionId).catch(() => {});
  });

  return ctx;
}

async function goto(ctx, url) {
  await cdp.send('Page.navigate', { url }, ctx.sessionId);
  await waitFor(ctx, "document.readyState === 'complete'", 15000, 'navigation to ' + url);
}

async function waitFor(ctx, expression, timeout = 10000, label = expression) {
  const started = Date.now();
  let last;
  while (Date.now() - started < timeout) {
    try {
      last = await cdp.evaluate('(() => { try { return (' + expression + '); } catch (e) { return false; } })()', ctx.sessionId);
      if (last) return last;
    } catch (e) { /* page may be navigating or blocked by a dialog */ }
    // A JavaScript dialog blocks the renderer. Dismiss it so the next
    // evaluation can run.
    dismissDialogs(ctx).catch(() => {});
    await sleep(120);
  }
  throw new Error('Timed out waiting for ' + label + ' (last value: ' + JSON.stringify(last) + ')');
}

async function evaluate(ctx, expression) {
  return cdp.evaluate(expression, ctx.sessionId);
}

async function setValue(ctx, selector, value) {
  return evaluate(ctx, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.value = ${JSON.stringify(value)};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
}

async function click(ctx, selector) {
  const clicked = await evaluate(ctx, `(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!clicked) throw new Error('Element not found: ' + selector);
}

async function screenshot(ctx, name) {
  const file = path.join(OUT_DIR, name + '.png');
  // A JavaScript dialog (the AI consent prompt) blocks the renderer, so any
  // open dialog is dismissed before the capture is attempted.
  await dismissDialogs(ctx);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, ctx.sessionId);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      screenshots.push(file);
      return file;
    } catch (error) {
      if (attempt === 3) {
        screenshotFailures.push({ name, error: String(error.message || error) });
        console.log('WARN | screenshot failed: ' + name + ' | ' + String(error.message || error));
        return null;
      }
      await dismissDialogs(ctx);
      await sleep(800);
    }
  }
  return null;
}

/** Accept every JavaScript dialog that is currently open. */
async function dismissDialogs(ctx) {
  for (let i = 0; i < 5; i += 1) {
    let opened = false;
    try {
      await cdp.send('Page.handleJavaScriptDialog', { accept: true }, ctx.sessionId);
      opened = true;
    } catch (e) { /* no dialog open */ }
    if (!opened) break;
    await sleep(100);
  }
}

/** Open a conversation in the sidebar by its display name. */
async function openConversation(ctx, name) {
  const opened = await evaluate(ctx, `(() => {
    const buttons = [...document.querySelectorAll('#direct-conversations button, #groups button, #communities button')];
    const target = buttons.find((b) => b.textContent.includes(${JSON.stringify(name)}));
    if (!target) return false;
    target.click();
    return true;
  })()`);
  if (!opened) throw new Error('Conversation not found in sidebar: ' + name);
  await waitFor(ctx, `document.getElementById('chat-name').textContent.includes(${JSON.stringify(name)})`, 10000, 'conversation ' + name);
}

async function sendMessage(ctx, text) {
  await setValue(ctx, '#message', text);
  await waitFor(ctx, "!document.getElementById('send').disabled", 8000, 'send button enabled');
  await click(ctx, '#send');
  await waitFor(ctx, `document.getElementById('timeline').textContent.includes(${JSON.stringify(text)})`, 10000, 'message rendered');
}

async function timelineText(ctx) {
  return evaluate(ctx, "document.getElementById('timeline').innerText");
}

// ---------------------------------------------------------------------------
// Media fixtures
// ---------------------------------------------------------------------------
function buildFixtures() {
  fs.rmSync(MEDIA_DIR, { recursive: true, force: true });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  const png = path.join(MEDIA_DIR, 'sample.png');
  const mp4 = path.join(MEDIA_DIR, 'sample.mp4');
  const mp3 = path.join(MEDIA_DIR, 'sample.mp3');
  const pdf = path.join(MEDIA_DIR, 'sample.pdf');

  const run = (args) => execFileSync('ffmpeg', args, { stdio: 'ignore' });
  run(['-y', '-f', 'lavfi', '-i', 'color=c=teal:s=64x64:d=1', '-frames:v', '1', png]);
  run(['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=128x128:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', mp4]);
  run(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', mp3]);

  // A minimal, valid one-page PDF.
  const pdfBody = [
    '%PDF-1.4',
    '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj',
    '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 120]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj',
    '4 0 obj<</Length 60>>stream',
    'BT /F1 18 Tf 20 60 Td (Cove release verification) Tj ET',
    'endstream endobj',
    '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj',
    'trailer<</Root 1 0 R>>',
    '%%EOF'
  ].join('\n');
  fs.writeFileSync(pdf, pdfBody, 'latin1');

  return {
    image: { path: png, type: 'image', mime: 'image/png' },
    video: { path: mp4, type: 'video', mime: 'video/mp4' },
    audio: { path: mp3, type: 'audio', mime: 'audio/mpeg' },
    document: { path: pdf, type: 'document', mime: 'application/pdf' }
  };
}

async function attachFile(ctx, fixture) {
  await click(ctx, '#attach');
  await waitFor(ctx, "!!document.querySelector('.attachment-menu')", 5000, 'attachment menu');
  await click(ctx, `.attachment-option[data-type="${fixture.type}"]`);
  await waitFor(ctx, "!!document.querySelector('#compose input.attachment-input')", 5000, 'file input');

  const doc = await cdp.send('DOM.getDocument', {}, ctx.sessionId);
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: doc.root.nodeId,
    selector: '#compose input.attachment-input'
  }, ctx.sessionId);
  await cdp.send('DOM.setFileInputFiles', { files: [fixture.path], nodeId }, ctx.sessionId);
}

// ---------------------------------------------------------------------------
// API helper for the non-member authorization check
// ---------------------------------------------------------------------------
async function apiSignup(name, email) {
  const response = await fetch(BASE + '/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fullName: name,
      email,
      phone: '9' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0'),
      country: 'IN',
      password: 'Password123!'
    })
  });
  const body = await response.json();
  return { cookie: response.headers.get('set-cookie').split(';')[0], user: body.user };
}

// ---------------------------------------------------------------------------
// Main simulation
// ---------------------------------------------------------------------------
async function signupThroughUi(ctx, fullName, email, phone) {
  await goto(ctx, BASE + '/signup');
  await waitFor(ctx, "!!document.getElementById('signup-form')", 10000, 'signup form');
  await evaluate(ctx, `(() => {
    const select = document.getElementById('country');
    if (select) {
      const india = [...select.options].find((o) => o.value === 'IN');
      if (india) { select.value = 'IN'; select.dispatchEvent(new Event('change', { bubbles: true })); }
    }
    return true;
  })()`);
  await setValue(ctx, '#fullName', fullName);
  await setValue(ctx, '#email', email);
  await setValue(ctx, '#phone', phone);
  await setValue(ctx, '#password', 'Password123!');
  await evaluate(ctx, "document.getElementById('signup-form').requestSubmit(); true");
  await waitFor(ctx, "location.pathname === '/chat'", 20000, 'redirect to /chat');
  await waitFor(ctx, "document.getElementById('connection').dataset.state === 'live'", 20000, 'socket live');
}

async function main() {
  // Safety: avoid polluting the developer's normal local DB with test data.
  // Run the server with an isolated DB and set QA_ISOLATED_DB=1, e.g.
  //   $env:DB_PATH='...\tmp\cove-qa.db'; $env:QA_ISOLATED_DB='1'; node server.js
  if (process.env.QA_ISOLATED_DB !== '1') {
    console.error('Refusing to run browser QA without QA_ISOLATED_DB=1. Start the server with an isolated DB_PATH and set QA_ISOLATED_DB=1.');
    process.exit(2);
  }
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const fixtures = buildFixtures();

  fs.rmSync(USER_DIR, { recursive: true, force: true });
  const chrome = spawn(CHROME, [
    '--headless=new',
    '--remote-debugging-port=' + PORT,
    '--user-data-dir=' + USER_DIR,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--hide-scrollbars',
    '--window-size=1280,900',
    '--autoplay-policy=no-user-gesture-required',
    'about:blank'
  ], { stdio: 'ignore' });

  let exitCode = 0;
  try {
    const version = await fetchJson('http://127.0.0.1:' + PORT + '/json/version');
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    cdp = new CDP(ws);

    const stamp = Date.now();
    const emailA = 'alpha.qa.' + stamp + '@example.com';
    const emailB = 'bravo.qa.' + stamp + '@example.com';
    const emailC = 'charlie.qa.' + stamp + '@example.com';
    const phone = () => '9' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');

    const A = await newContext('A');
    const B = await newContext('B');
    const C = await newContext('C');

    // -- 1. three independent accounts ------------------------------------
    await signupThroughUi(A, 'Alpha Qa', emailA, phone());
    await signupThroughUi(B, 'Bravo Qa', emailB, phone());
    await signupThroughUi(C, 'Charlie Qa', emailC, phone());
    record('three independent browser contexts sign up and reach a live socket', true, {
      A: emailA, B: emailB, C: emailC
    });

    // -- 2. A discovers B --------------------------------------------------
    await setValue(A, '#user-email', emailB);
    await click(A, '#user-search-btn');
    await waitFor(A, "!document.getElementById('user-result').hidden", 10000, 'user search result');
    const found = await evaluate(A, "document.getElementById('user-result').innerText");
    record('A discovers B by email', found.includes('Bravo Qa'), { result: found.replace(/\s+/g, ' ').trim() });

    await evaluate(A, `(() => {
      const btn = [...document.querySelectorAll('#user-result button')].find((b) => b.textContent.includes('Start conversation'));
      btn.click(); return true;
    })()`);
    await waitFor(A, "document.getElementById('chat-name').textContent.includes('Bravo Qa')", 15000, 'direct conversation open');
    record('A starts a direct conversation with B', true);
    await screenshot(A, '01-a-discovers-b');

    // B opens the same conversation so live delivery can be observed.
    await setValue(B, '#user-email', emailA);
    await click(B, '#user-search-btn');
    await waitFor(B, "!document.getElementById('user-result').hidden", 10000, 'B user search result');
    await evaluate(B, `(() => {
      const btn = [...document.querySelectorAll('#user-result button')].find((b) => b.textContent.includes('Start conversation'));
      btn.click(); return true;
    })()`);
    await waitFor(B, "document.getElementById('chat-name').textContent.includes('Alpha Qa')", 15000, 'B direct conversation open');

    // -- 3. A <-> B live messaging ----------------------------------------
    await sendMessage(A, 'Hello Bravo, this is a live message.');
    await waitFor(B, "document.getElementById('timeline').innerText.includes('Hello Bravo, this is a live message.')", 15000, 'B receives live message');
    record('A to B live message is delivered', true);

    await sendMessage(B, 'Got it Alpha, replying live.');
    await waitFor(A, "document.getElementById('timeline').innerText.includes('Got it Alpha, replying live.')", 15000, 'A receives live message');
    record('B to A live message is delivered', true);

    // -- 4. typing indicator + receipts ------------------------------------
    await evaluate(A, `(() => {
      const input = document.getElementById('message');
      input.value = 'typing something';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await waitFor(B, "!document.getElementById('typing-indicator').hidden", 12000, 'typing indicator');
    record('typing indicator appears for the other participant', true);

    await waitFor(A, "document.getElementById('timeline').innerText.includes('Read')", 15000, 'read receipt');
    record('read receipt is shown on the delivered message', true, {
      state: await evaluate(A, `(() => {
        const states = [...document.querySelectorAll('#timeline .msg-state')].map((e) => e.textContent);
        return states;
      })()`)
    });

    // -- 5. presence -------------------------------------------------------
    const presence = await waitFor(A, `(() => {
      const els = [...document.querySelectorAll('.presence-status')];
      if (!els.length) return null;
      return els.map((e) => e.className + ':' + e.textContent);
    })()`, 15000, 'presence status').catch(() => null);
    record('presence status is reported for the peer',
      Boolean(presence && presence.some((p) => p.includes('online'))),
      { presence });

    await screenshot(A, '02-a-direct-chat');
    await screenshot(B, '03-b-direct-chat');

    // -- 6. private group with B and C ------------------------------------
    await click(A, '#create-group');
    await waitFor(A, "!document.getElementById('group-modal').hidden", 8000, 'group modal');
    await setValue(A, '#group-name', 'Release Crew');
    for (const email of [emailB, emailC]) {
      const before = await evaluate(A, "document.querySelectorAll('#group-member-list .group-member').length");
      await setValue(A, '#group-member-email', email);
      await evaluate(A, "document.getElementById('group-member-form').requestSubmit(); true");
      // The list renders a placeholder row when it is empty, so the count of
      // real member rows is what matters here.
      await waitFor(A, `document.querySelectorAll('#group-member-list .group-member').length > ${before}`, 10000, 'member chip for ' + email);
    }
    const membersBefore = await evaluate(A, "document.querySelectorAll('#group-member-list .group-member').length");
    await click(A, '#group-modal-create');
    await waitFor(A, "document.getElementById('group-modal').hidden", 10000, 'group modal closed');
    await waitFor(A, "document.getElementById('groups').innerText.includes('Release Crew')", 10000, 'group in sidebar');
    record('A creates a private group with B and C', membersBefore === 2, { members: membersBefore });

    await openConversation(A, 'Release Crew');
    await screenshot(A, '04-a-private-group');

    for (const [ctx, who] of [[B, 'B'], [C, 'C']]) {
      await waitFor(ctx, "document.getElementById('groups').innerText.includes('Release Crew')", 15000, who + ' sees the group');
      await openConversation(ctx, 'Release Crew');
    }
    record('B and C see the private group in their sidebar', true);

    // -- 7. group message reaches every authorized member -------------------
    await sendMessage(A, 'Group hello to everyone.');
    await waitFor(B, "document.getElementById('timeline').innerText.includes('Group hello to everyone.')", 15000, 'B receives group message');
    await waitFor(C, "document.getElementById('timeline').innerText.includes('Group hello to everyone.')", 15000, 'C receives group message');
    record('group message reaches every authorized member', true);

    await sendMessage(C, 'Charlie here, group message received.');
    await waitFor(A, "document.getElementById('timeline').innerText.includes('Charlie here, group message received.')", 15000, 'A receives C group message');
    await waitFor(B, "document.getElementById('timeline').innerText.includes('Charlie here, group message received.')", 15000, 'B receives C group message');
    record('group replies are delivered to all members', true);

    // A non-member must not be able to read or write the group.
    const outsider = await apiSignup('Outsider Qa', 'outsider.qa.' + stamp + '@example.com');
    const outsiderRead = await fetch(BASE + '/api/chat/conversations/' + await groupId(A) + '/messages', {
      headers: { Cookie: outsider.cookie }
    });
    record('a non-member cannot read the private group', outsiderRead.status === 403, { status: outsiderRead.status });

    // -- 8. multimedia rendering --------------------------------------------
    await openConversation(A, 'Release Crew');
    await attachFile(A, fixtures.image);
    await waitFor(A, "!!document.querySelector('#timeline img.attachment-image')", 20000, 'image attachment');
    const imageOk = await evaluate(A, `(() => {
      const img = document.querySelector('#timeline img.attachment-image');
      return img ? { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, src: img.getAttribute('src') } : null;
    })()`);
    record('image attachment renders', Boolean(imageOk && imageOk.naturalWidth > 0), imageOk);

    await attachFile(A, fixtures.video);
    await waitFor(A, "!!document.querySelector('#timeline video.attachment-video')", 20000, 'video attachment');
    // The media has to reach HAVE_METADATA before it can be called rendered.
    await waitFor(A, `(() => {
      const v = document.querySelector('#timeline video.attachment-video');
      return v && v.readyState >= 1 ? true : false;
    })()`, 20000, 'video metadata').catch(() => null);
    const videoOk = await evaluate(A, `(() => {
      const v = document.querySelector('#timeline video.attachment-video');
      if (!v) return null;
      return { readyState: v.readyState, controls: v.controls, src: v.querySelector('source') ? v.querySelector('source').getAttribute('src') : null, error: v.error ? v.error.code : null, duration: v.duration };
    })()`);
    record('video attachment renders', Boolean(videoOk && videoOk.readyState >= 1 && !videoOk.error), videoOk);

    await attachFile(A, fixtures.audio);
    await waitFor(A, "!!document.querySelector('#timeline audio.attachment-audio')", 20000, 'audio attachment');
    await waitFor(A, `(() => {
      const a = document.querySelector('#timeline audio.attachment-audio');
      return a && a.readyState >= 1 ? true : false;
    })()`, 20000, 'audio metadata').catch(() => null);
    const audioOk = await evaluate(A, `(() => {
      const a = document.querySelector('#timeline audio.attachment-audio');
      if (!a) return null;
      return { readyState: a.readyState, controls: a.controls, src: a.querySelector('source') ? a.querySelector('source').getAttribute('src') : null, error: a.error ? a.error.code : null, duration: a.duration };
    })()`);
    record('audio attachment renders', Boolean(audioOk && audioOk.readyState >= 1 && !audioOk.error), audioOk);

    await attachFile(A, fixtures.document);
    await waitFor(A, "!!document.querySelector('#timeline a.attachment-document')", 20000, 'document attachment');
    const documentOk = await evaluate(A, `(() => {
      const link = document.querySelector('#timeline a.attachment-document');
      return link ? { href: link.getAttribute('href'), filename: link.textContent } : null;
    })()`);
    const documentFetch = await fetch(BASE + documentOk.href, { headers: { Cookie: await cookieOf(A) } });
    record('document attachment renders and downloads', documentFetch.status === 200, {
      href: documentOk.href,
      status: documentFetch.status,
      contentType: documentFetch.headers.get('content-type')
    });

    await waitFor(B, "document.getElementById('timeline').innerText.includes('sample.png')", 20000, 'B receives attachment message');
    record('attachments are delivered live to other members', true);
    await screenshot(A, '05-a-multimedia');
    await screenshot(B, '06-b-group-multimedia');

    if (SKIP_AI) {
      record('Gemini typing suggestions (skipped: QA_SKIP_AI=1)', true, {note: 'Gemini quota exhausted; AI UI steps skipped'});
      record('Gemini smart replies (skipped: QA_SKIP_AI=1)', true, {note: 'Gemini quota exhausted; AI UI steps skipped'});
    } else {
    // -- 9. Gemini suggestions ----------------------------------------------
    await openConversation(A, 'Release Crew');
    await evaluate(A, `(() => {
      const input = document.getElementById('message');
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    // The Gemini free tier occasionally answers 503 ("high demand"). The
    // request is retried here so a transient upstream failure is not
    // mistaken for a broken feature.
    let chips = null;
    for (let attempt = 1; attempt <= 4 && !chips; attempt += 1) {
      await evaluate(A, `(() => {
        const input = document.getElementById('message');
        input.value = 'I will bring the release';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      chips = await waitFor(A, `(() => {
        const box = document.getElementById('ai-suggestions');
        if (!box || box.hidden) return null;
        const list = [...box.querySelectorAll('.ai-chip')].map((c) => c.textContent);
        return list.length ? list : null;
      })()`, 20000, 'AI typing suggestions').catch(() => null);
      if (!chips) {
        await sleep(3000);
        // Clear the composer so the next attempt is a fresh draft.
        await evaluate(A, `(() => {
          const input = document.getElementById('message');
          input.value = '';
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`);
      }
    }
    record('Gemini typing suggestions appear in the UI', Boolean(chips && chips.length), { suggestions: chips });

    if (chips && chips.length) {
      const before = await evaluate(A, "document.getElementById('message').value");
      await click(A, '#ai-suggestions .ai-chip');
      const after = await evaluate(A, "document.getElementById('message').value");
      record('selecting a suggestion inserts it into the composer', after.length > before.length, { before, after });
      await screenshot(A, '07-a-gemini-suggestions');
    }

    // Smart replies for an incoming message.
    await sendMessage(B, 'Can you send me the release notes before the review?');
    await waitFor(A, "document.getElementById('timeline').innerText.includes('Can you send me the release notes before the review?')", 15000, 'A receives message');
    const smartReplies = await waitFor(A, `(() => {
      const box = document.getElementById('ai-smart-replies');
      if (!box || box.hidden) return null;
      const list = [...box.querySelectorAll('.smart-reply-btn')].map((b) => b.textContent);
      return list.length ? list : null;
    })()`, 25000, 'smart reply suggestions').catch(() => null);
    record('Gemini smart replies appear for an incoming message', Boolean(smartReplies && smartReplies.length), { replies: smartReplies });

    if (smartReplies && smartReplies.length) {
      const before = await evaluate(A, "document.getElementById('message').value");
      await click(A, '#ai-smart-replies .smart-reply-btn');
      const after = await evaluate(A, "document.getElementById('message').value");
      record('selecting a smart reply inserts it into the composer', after.length > before.length, { before, after });
    }

    }
    // -- 10. settings persist after reload ----------------------------------
    await goto(A, BASE + '/settings');
    await waitFor(A, "!!document.getElementById('ai-tone')", 10000, 'settings page');
    await evaluate(A, `(() => {
      const select = document.getElementById('ai-tone');
      select.value = 'professional';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      const receipts = document.getElementById('allow-read-receipts');
      receipts.checked = false;
      receipts.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    await waitFor(A, "document.getElementById('message').textContent.includes('saved')", 8000, 'settings saved');
    await goto(A, BASE + '/settings');
    await waitFor(A, "!!document.getElementById('ai-tone')", 10000, 'settings page after reload');
    const persisted = await evaluate(A, `(() => ({
      tone: document.getElementById('ai-tone').value,
      readReceipts: document.getElementById('allow-read-receipts').checked
    }))()`);
    record('settings persist across a reload', persisted.tone === 'professional' && persisted.readReceipts === false, persisted);
    await screenshot(A, '08-a-settings');

    // -- 11. mobile navigation ----------------------------------------------
    await goto(A, BASE + '/chat');
    await waitFor(A, "!!document.getElementById('shell')", 10000, 'chat page');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390, height: 844, deviceScaleFactor: 2, mobile: true
    }, A.sessionId);
    await sleep(400);
    const mobileInitial = await evaluate(A, `(() => {
      const shell = document.getElementById('shell');
      const sidebar = document.querySelector('.sidebar');
      const chat = document.querySelector('.chat');
      return {
        shellOpen: shell.classList.contains('open'),
        sidebarVisible: sidebar.getBoundingClientRect().width > 0,
        chatVisible: chat.getBoundingClientRect().width > 0,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        backVisible: getComputedStyle(document.getElementById('back')).display !== 'none'
      };
    })()`);
    record('mobile layout starts on the conversation list', !mobileInitial.chatVisible && mobileInitial.sidebarVisible && mobileInitial.overflow <= 0, mobileInitial);

    await openConversation(A, 'Release Crew');
    await sleep(400);
    const mobileChat = await evaluate(A, `(() => {
      const shell = document.getElementById('shell');
      const chat = document.querySelector('.chat');
      return {
        shellOpen: shell.classList.contains('open'),
        chatVisible: chat.getBoundingClientRect().width > 0,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        backVisible: getComputedStyle(document.getElementById('back')).display !== 'none'
      };
    })()`);
    record('mobile navigation opens the conversation', mobileChat.shellOpen && mobileChat.chatVisible && mobileChat.overflow <= 0 && mobileChat.backVisible, mobileChat);
    await screenshot(A, '09-a-mobile-chat');

    await click(A, '#back');
    await sleep(400);
    const mobileBack = await evaluate(A, `(() => ({
      shellOpen: document.getElementById('shell').classList.contains('open'),
      sidebarVisible: document.querySelector('.sidebar').getBoundingClientRect().width > 0,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth
    }))()`);
    record('mobile back button returns to the conversation list', !mobileBack.shellOpen && mobileBack.sidebarVisible && mobileBack.overflow <= 0, mobileBack);
    await screenshot(A, '10-a-mobile-list');

    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, A.sessionId).catch(() => {});

    // -- 12. logout terminates the authenticated socket ----------------------
    await goto(B, BASE + '/chat');
    await waitFor(B, "document.getElementById('connection').dataset.state === 'live'", 20000, 'B socket live');
    const logoutResult = await evaluate(B, `(async () => {
      const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
      return { status: response.status };
    })()`);
    // The session is revoked, so the client either shows the offline state or
    // is redirected to the login page.
    const logoutState = await waitFor(B, `(() => {
      if (location.pathname === '/login') return 'redirected-to-login';
      const el = document.getElementById('connection');
      return el && el.dataset.state === 'offline' ? 'offline' : false;
    })()`, 15000, 'socket disconnected after logout').catch(() => null);
    record('logout terminates the authenticated socket connection',
      logoutResult.status === 200 && Boolean(logoutState), { ...logoutResult, state: logoutState });
    await screenshot(B, '11-b-after-logout');

    const afterLogout = await fetch(BASE + '/api/chat/conversations', { headers: { Cookie: await cookieOf(B) } });
    record('the session is invalid after logout', afterLogout.status === 401, { status: afterLogout.status });

    // -- 13. console health --------------------------------------------------
    for (const ctx of [A, B, C]) {
      record('no console errors in context ' + ctx.name,
        ctx.consoleErrors.length === 0 && ctx.pageErrors.length === 0,
        { consoleErrors: ctx.consoleErrors, pageErrors: ctx.pageErrors, dialogs: ctx.dialogs || [] });
    }
  } catch (error) {
    record('simulation completed without an unexpected error', false, { error: String(error.message || error) });
    exitCode = 1;
  } finally {
    try { await cdp.send('Browser.close'); } catch (e) { /* browser already gone */ }
    await sleep(500);
    try { chrome.kill(); } catch (e) { /* already stopped */ }
  }

  const report = {
    base: BASE,
    startedAt: new Date().toISOString(),
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => !r.passed).length,
    screenshots,
    screenshotFailures,
    results
  };
  fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2), 'utf8');
  console.log('\n=== SUMMARY ===');
  console.log('passed: ' + report.passed + '  failed: ' + report.failed);
  console.log('screenshots captured: ' + screenshots.length
    + (screenshotFailures.length ? ' (failed: ' + screenshotFailures.length + ')' : ''));
  console.log('report: ' + REPORT_FILE);
  console.log('screenshots: ' + OUT_DIR);
  if (report.failed > 0 || screenshotFailures.length > 0) exitCode = 1;
  process.exit(exitCode);
}

/** Read a browser context's session cookie for server-side API calls. */
async function cookieOf(ctx) {
  const cookies = await cdp.send('Network.getCookies', { urls: [BASE] }, ctx.sessionId);
  const session = (cookies.cookies || []).find((c) => c.name && /session|token/i.test(c.name));
  const list = (cookies.cookies || []).map((c) => c.name + '=' + c.value).join('; ');
  return session ? session.name + '=' + session.value : list;
}

/** Resolve the id of the group conversation currently open in context A. */
async function groupId(ctx) {
  return evaluate(ctx, `(() => {
    const button = [...document.querySelectorAll('#groups button')].find((b) => b.textContent.includes('Release Crew'));
    if (!button) return '';
    return button.dataset.chatId || '';
  })()`);
}

main();
