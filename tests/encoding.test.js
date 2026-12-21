const fs = require('fs');
const path = require('path');
const os = require('os');

const views = ['chat.html','login.html','signup.html','account.html','settings.html']
  .map((f) => path.join(__dirname, '..', 'views', f));

describe('Encoding / mojibake regression', () => {
  test('HTML views declare UTF-8 charset near head start', () => {
    for (const file of views) {
      const html = fs.readFileSync(file, 'utf8');
      expect(html).toMatch(/<head>[^]*?<meta charset="UTF-8">/i);
    }
  });

  test('source HTML/JS/CSS contain no common mojibake sequences', () => {
    const roots = [path.join(__dirname, '..', 'views'), path.join(__dirname, '..', 'public')];
    const files = [];
    for (const root of roots) {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        const full = path.join(root, entry.name);
        if (entry.isDirectory()) {
          for (const sub of fs.readdirSync(full)) files.push(path.join(full, sub));
        } else {
          files.push(full);
        }
      }
    }
    const bad = [];
    for (const file of files) {
      if (!/\.(html|css|js|svg)$/.test(file)) continue;
      const s = fs.readFileSync(file, 'utf8');
      if (/\uFFFD/.test(s)) bad.push(file + ': replacement char');
      if (/â(?:€™|€œ|€�|€¦|€)|Â·|â˜|âž|â†|âœ•|Ã©|Ã¨/.test(s)) bad.push(file + ': mojibake');
    }
    expect(bad).toEqual([]);
  });

  test('chat composer uses accessible text/SVG controls (no emoji glyph icons)', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'views', 'chat.html'), 'utf8');
    expect(html).toContain('placeholder="Write a message..."');
    expect(html).toContain('Enter to send &middot; Shift + Enter for a new line');
    expect(html).toContain('id="emoji"');
    expect(html).toContain('id="attach"');
    expect(html).toContain('aria-label="Send message"');
    expect(html).not.toMatch(/â€¦|â˜º|âž¤|Â·|âœ•|â†|â†“/);
  });

  test('Unicode/emoji survives SQLite store round-trip (isolated DB)', async () => {
    const { createStore } = require('../src/db/store');
    const dbPath = path.join(os.tmpdir(), `cove-encoding-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
    const store = createStore(dbPath);
    try {
      const a = store.createUser({ fullName: 'Alice', email: 'alice@example.com', phone: '1234567890', country: 'IN', passwordHash: 'x' });
      const b = store.createUser({ fullName: 'Bob', email: 'bob@example.com', phone: '1234567891', country: 'IN', passwordHash: 'x' });
      const convo = store.createOrGetDirectConversation(a.id, b.id);
      const text = 'Hello नमस्ते తెలుగు 👋';
      const msg = store.createMessage(convo.id, a, text);
      const messages = store.listMessages(convo.id, 50);
      const found = messages.find((m) => m.id === msg.id);
      expect(found).toBeTruthy();
      expect(found.text).toBe(text);
    } finally {
      store.close();
      try { fs.unlinkSync(dbPath); } catch {}
      try { fs.unlinkSync(dbPath + '-wal'); } catch {}
      try { fs.unlinkSync(dbPath + '-shm'); } catch {}
    }
  });
});
