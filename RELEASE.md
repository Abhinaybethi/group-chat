# Release Preparation — Cove (Phase 19G)

Status: **release verified locally; not deployed to AWS** (as required).
Commit: `fix(cove): complete final integration and release verification`

## 1. Startup command

```bash
npm start          # node server.js
```

Server listens on `PORT` (default 3000) at `HOST` (default `127.0.0.1`).

## 2. Environment variables

`.env` is gitignored and must never be committed; `.env.example` is the sanitized
template. Shell/PM2 env vars always win over `.env`.

| Variable | Purpose | Default / example |
| --- | --- | --- |
| `PORT` | HTTP listen port | 3000 |
| `HOST` | bind host | 127.0.0.1 |
| `DATABASE_PATH` | SQLite file (or `:memory:`) | `./data/cove.sqlite` |
| `GEMINI_API_KEY` | Google Gemini API key (secret) | required for AI |
| `GEMINI_MODEL` | model id | `gemini-3.5-flash-lite` |
| `AI_SUGGESTIONS_ENABLED` | enable AI suggestion features | true |
| `AI_DEBOUNCE_MS` | debounce for predictive suggestions | 600 |
| `AI_CONTEXT_LIMIT` | recent messages sent as AI context | 5 |
| `AI_CACHE_TTL_SECONDS` | suggestion cache TTL | 120 |
| `AI_REQUEST_TIMEOUT_MS` | per-request timeout | 5000 |
| `AI_REQUEST_ATTEMPTS` | retry attempts for transient errors | 2 |
| `AI_RATE_LIMIT_PER_MINUTE` | per-user AI rate limit | 12 (global cap 14: free tier allows 15 req/min/model) |
| `CHAT_ARCHIVE_ENABLED` | opt-in archive job | false (true to enable) |
| `CHAT_ARCHIVE_CRON` | cron expression | `0 0 0 * * *` |
| `CHAT_ARCHIVE_TIMEZONE` | archive job timezone | `Asia/Kolkata` |
| `CHAT_ARCHIVE_RETENTION_HOURS` | archive retention | 24 |
| `CHAT_ARCHIVE_BATCH_SIZE` | rows per archive batch | 1000 |
| `AWS_S3_BUCKET`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | S3 mode (secret) | unset → local storage fallback |
| `MEDIA_MAX_FILE_SIZE_MB`, `MEDIA_URL_EXPIRY_SECONDS` | media limits | 25 / 900 |

Env loading is done by the explicit parser in `src/config/env.js`, wired in
`server.js` before anything reads `process.env`.

## 3. Database

Engine: **SQLite via `node:sqlite`** (`DatabaseSync`, built into Node >= 22.13).

Migrations are non-destructive and idempotent, run at store creation:
`CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` plus guarded
`ALTER TABLE ... ADD COLUMN` (duplicate-column errors are ignored).
No external migration tool is required; a fresh database gets all schema
automatically.

## 4. PM2 config sketch (not applied — no AWS deployment)

```js
// pm2.config.js
module.exports = {
  apps: [{
    name: 'cove',
    script: 'server.js',
    env: {
      NODE_ENV: 'production',
      PORT: 3000,
      // GEMINI_API_KEY, AWS_S3_* etc. must be set here or in an env file,
      // never in the repo
    },
    // listen on 0.0.0.0 when deploying behind a proxy; cookies must then
    // rely on HTTPS (NODE_ENV=production requires HTTPS for Secure cookies)
  }]
};
```

## 5. Verification results

### Gemini (live API)
- Authoritative paced run (recorded earlier; the free tier quota is now
  exhausted — current upstream returns 503 "high demand" / 429
  RESOURCE_EXHAUSTED). Do not retry live calls now.
- Model used: `gemini-3.5-flash-lite` (all retired models 404 for this key);
  `modelSupported: true`, `availableModelCount: 30`.
- Predictive drafts: **5/5 real content** (each ≤15 words, all distinct).
- Smart replies: **5/5 real content** (each ≤6 words, all distinct).
- Latency (paced run): predictive min 833 ms / max 8548 ms; smart replies
  min 1052 ms / max 4320 ms; overall p50 1550 ms.
- Failure resilience: with a wrong model, health still answers, AI endpoints
  return 200 with empty arrays, REST send returns 201, live socket delivery
  and history work.

### AI latency and limits
- Timeout 5000 ms, 2 attempts, retry delay 1000 ms; only transient upstream
  errors (abort/timeout/429/5xx/unavailable/high demand/resource exhausted)
  are retried.
- Rate limits: per-user `AI_RATE_LIMIT_PER_MINUTE` (default 12) plus a global
  per-minute cap of 14 (free tier caps at 15 req/min/model).

### AWS S3 readiness
- Report: `storageMode: local`, `s3Enabled: false`.
- Missing configuration (exactly): `AWS_S3_BUCKET`, `AWS_REGION`,
  `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
- Local fallback verified end to end: upload ok, bytes match, authorized
  `/api/chat/media/...` URL, cleanup ok (test file deleted). Required IAM
  permissions for a real bucket (GetObject/PutObject/DeleteObject/GetObject
  for presigned reads) and bucket requirements are documented; no AWS
  resources were created (no paid resources without approval).

### Chat archive
- Isolation: archiving ran against a dedicated test database.
- Implementation: env-driven config with `retentionHours`/`batchSize`
  overrides; composite `(created_at, id)` cursor; `INSERT OR IGNORE`
  idempotency; single transaction with rollback; media URL support.
- REST: `GET /api/chat/conversations/:id/archived-messages` (membership
  enforced) and `listArchivedMessages()` returns `{messages, hasMore}`;
  UI archive panel (`#archive-btn`, `#archive-panel`, `#archive-list`,
  `#archive-more`).
- 19 new archive/env/model tests in `tests/release.test.js`.

### Browser QA (3 independent Chrome contexts)
- 29/29 checks pass in `QA_SKIP_AI=1` mode; the two Gemini UI steps are
  replaced by explicit skip records because the free tier quota is
  exhausted.
- Non-AI coverage: signup per context, A↔B discovery, live messaging,
  typing indicator, read receipts (Read state shown), presence (online
  label), private group with B+C, group delivery to all members,
  non-member 403, image/video/audio/document attachments render
  (video/audio readyState=4), live attachment delivery, settings persist
  after reload, mobile layout (390×844) + back button, logout terminates
  socket, session invalid after logout, no console errors.
- 10 screenshots in
  `C:\Users\abhin\AppData\Local\Temp\opencode\opencode\cove-19g-shots`
  (AI screenshots absent because AI steps were skipped).
- Browser harness updated: `QA_SKIP_AI=1` skips Gemini-dependent steps;
  JS dialogs auto-dismissed; CDP send timeout 20 s.

### Security / secrets
- `.env` is ignored (`git check-ignore -v .env`) and the live key was moved
  out of Git; `.env.example` is secret-free (no `AIza…`/`AQ.…` patterns).
- No API key patterns in `public/` or `views/`.
- Session cookies: `httpOnly: true`, `sameSite: 'strict'`.
- Read receipts and presence bugs found this phase were genuinely broken
  (server wrote to a transient object, client never emitted presence) and
  are fixed; new group members now see newly created groups
  (`conversation:added`).

### Regression suite
- Full suite (single final run): **134 passed, 9 suites** (baseline 112/8 +
  22 new: 19 release tests + 3 e2e tests).
- All modified JS files syntax-check clean (43 files).

## 6. Remaining blockers

1. **Gemini live key quota exhausted** — free tier caps at 15 req/min/model
   (429 RESOURCE_EXHAUSTED / 503 high demand). Recorded live results above
   are authoritative; rotating the key is a user action. The key still
   exists in Git history (commits `0198c8f`, `17d443c`, `697767c`,
   `821fbcd`) and must be revoked/rotated on Google's side.
2. **AWS S3 not configured** — missing `AWS_S3_BUCKET`, `AWS_REGION`,
   `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`; no credentials, bucket,
   CLI, or `~/.aws` profile. Live S3 upload/retrieval/cleanup not performed.
3. **AI browser steps** — skipped in browser QA due to the quota; they need a
   working Gemini key.

## 7. SQLite production readiness (Phase 19H)

Engine: SQLite via `node:sqlite` (`DatabaseSync`). No architecture change.

Verified on a fresh file-backed database (`createStore`):

- **WAL mode** for file databases (`PRAGMA journal_mode = WAL`); in-memory
  databases keep the default journal.
- **Busy timeout**: `PRAGMA busy_timeout = 5000` (5 s) on the store connection.
- **Foreign keys**: `PRAGMA foreign_keys = ON`.
- **Conversation history index**: `idx_messages_convo_created` on
  `messages(conversation_id, created_at)` (added in Phase 19H).
- **Archive indexes**: `idx_archived_created_at`, `idx_archived_convo_created`,
  `idx_archived_id`.
- **Other indexes**: `idx_sessions_user`, `idx_sessions_expires`,
  `idx_members_user`, partial unique indexes for direct keys and client
  message ids.
- **Transactional archive migration**: archiving runs in a single
  transaction with rollback on failure (verified by the Phase 19G release
  suite).
- **Bounded pagination**: message/conversation listing clamps `limit` to a
  maximum of 200 (default 50).

### Backup and restoration procedure

Use the SQLite CLI (or any tool with SQLite backup support) against the
database file. The database uses WAL mode, so a backup must include the WAL
sidecar files or use the online backup API.

```bash
# Online backup (recommended; consistent copy including WAL)
sqlite3 /path/to/cove.sqlite ".backup '/path/to/cove-backup.sqlite'"

# Offline backup (file copy is only complete when no writes are in flight;
# prefer .backup above)
cp /path/to/cove.sqlite /path/to/cove-copy.sqlite
cp /path/to/cove.sqlite-wal /path/to/cove-copy.sqlite-wal 2>/dev/null || true
cp /path/to/cove.sqlite-shm /path/to/cove-copy.sqlite-shm 2>/dev/null || true
```

Restore into an isolated test database first (verify with the test suite),
then replace the live file:

```bash
sqlite3 /path/to/cove-restore.sqlite ".restore '/path/to/cove-backup.sqlite'"
```

Never restore over a live database without stopping the app and taking a
fresh backup first.

## 8. Phase 20C — UI/real-time hotfix (partial, local)

Commit: pending (this phase).

### Root causes fixed
- **Composer near top / large unused area below composer**: `.timeline` had no layout rules (no `flex:1`, no `min-height:0`, no overflow). Result: timeline collapsed to content height, composer followed near the top, remaining space sat below the composer. Fixed by making `.timeline` the flexible scroll container and keeping `.composer` anchored at the bottom of the chat column.
- **Messages rendered as unstyled plain text**: `.timeline`, `.message-row`, `.date`, `.bubble`, `.sender` had no CSS rules. Added explicit message layout/bubble styles (incoming left, outgoing right) using the Cove dark palette.
- **Typing indicator always visible**: `.typing-indicator` was `display:inline-flex` in CSS, overriding the HTML `hidden` attribute. Fixed with `[hidden]{display:none !important}` and `.typing-indicator[hidden]` guard.
- **Typing indicator showed no participant name**: client rendered static text ("is typing…"). Server now includes authenticated `userName` in typing events; client resolves/displays actual names (direct-chat participant name; supports multiple typers).
- **Typing state leaked/stuck across conversations**: indicator is scoped to active conversation id, auto-expires (5s), cleared on conversation switch, on disconnect, and server emits typing-stopped on disconnect.
- **Sidebar spacing / email input truncation / native scrollbars / header crowding**: compacted sidebar spacing, kept `min-width:0` flex inputs, added subtle scrollbar styling, made header wrap on narrow widths.

### S3 credential integration
- `src/services/s3.service.js` now uses the AWS SDK default credential provider chain when static keys are not configured (supports EC2 IAM role / IMDSv2). Static `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` are only used when both are explicitly provided (local dev).
- Added `MEDIA_STORAGE_MODE=auto|s3|local` (default auto). Production refuses implicit local-disk fallback unless `MEDIA_STORAGE_MODE=local` is explicitly set.
- S3 uploads set `ServerSideEncryption: 'AES256'`.
- `.env.example` updated (no static production keys).

### Tests (actual)
- Storage config tests: 3/3 pass (new `tests/storage.test.js`).
- Full regression: **149 passed, 11 suites, 0 failed** (`npx jest --runInBand`).

### Not completed / remaining blockers (honest)
- No Playwright/browser screenshot capture was executed in this run (no browser automation evidence/screenshots produced).
- No before/after network/request-count measurements were captured.
- No full WhatsApp/Telegram-level visual redesign pass (this was a root-cause UI correctness fix + palette alignment, not a pixel-perfect redesign).
- AI gateway "economical mode default / settings UI / provider budgets" were not reworked in this pass; existing Phase 19H behavior remains.
- Chat routes still contain pre-existing media upload edge-case code paths; only S3 credential/mode hardening was changed.
- Real AWS S3 app-level upload/download against the live bucket was not executed here (previous infra 6/6 noted by user; no deployment made).
- Typing stop-on-empty-input was partially patched; server disconnect stop + client expiry/switch clear are in place.


## 9. Phase 20E — Production reverse-proxy / S3 compatibility hardening (local code, not deployed)

Commit: `fix(cove): harden production reverse proxy and S3 media compatibility` (see git log for full hash).

### Root causes addressed
- **Reverse proxy / HTTPS detection**: Express did not set `trust proxy`, so behind Nginx TLS termination `req.protocol`/secure-cookie/proxy-aware IP handling could be wrong and Socket.IO origin validation compared `https://<domain>` to `http://<domain>` (node saw plain HTTP from loopback). Fixed with explicit `TRUST_PROXY` config (recommended `loopback`); only loopback is trusted.
- **Socket.IO origin behind proxy**: Socket allowRequest now uses X-Forwarded-Proto only when the direct peer is loopback and TRUST_PROXY is enabled; untrusted peers cannot spoof proto. Raw Engine.IO/Socket.IO requests remain handled by Socket.IO allowRequest (separate from Express).
- **S3 CSP blocking media**: CSP lacked `media-src` and did not allow the configured S3 bucket origin, which would block presigned S3 image/video/audio rendering. CSP now derives/validates the exact bucket origin (`https://<bucket>.s3.<region>.amazonaws.com`) and adds it to `img-src` and `media-src` only. No wildcard AWS domains; `script-src` remains `'self'`.
- **Upload memory bounding**: added small in-process concurrent upload limit (`MAX_CONCURRENT_UPLOADS`, default 2) for multer memoryStorage uploads; existing 25 MB per-file limit preserved; multer LIMIT_FILE_SIZE returns 413.

### S3 CORS
- **Not required for current Cove media rendering.** Presigned S3 GET URLs are used as `img`/`video`/`audio` sources and download links (normal browser resource/navigation loads), not `fetch()/XHR` reads. If future code fetches S3 objects via JS, configure bucket CORS for the Cove origin with GET/HEAD only.

### Required production environment variables (Cove)
```env
NODE_ENV=production
PORT=3001
HOST=127.0.0.1
TRUST_PROXY=loopback
DATABASE_PATH=/var/www/cove/data/cove.sqlite

# S3 (private bucket, EC2 IAM role / default credential chain; no static keys)
MEDIA_STORAGE_MODE=s3
AWS_REGION=ap-southeast-2
AWS_S3_BUCKET=cove-chat-media-ab2026
MEDIA_MAX_FILE_SIZE_MB=25
MEDIA_URL_EXPIRY_SECONDS=900
MAX_CONCURRENT_UPLOADS=2

# AI (keep disabled until explicitly configured)
AI_SUGGESTIONS_ENABLED=false
# GEMINI_API_KEY=... (do not commit)
```

### Dedicated Nginx configuration (Cove only; separate from Expense Tracker)
Use certbot-managed HTTPS certs for `cove-chat-ab2026.duckdns.org`. Keep Expense Tracker host config unchanged.

```nginx
# /etc/nginx/conf.d/cove-chat.conf  (example; adjust cert paths as issued by certbot)
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 80;
    listen [::]:80;
    server_name cove-chat-ab2026.duckdns.org;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name cove-chat-ab2026.duckdns.org;

    ssl_certificate /etc/letsencrypt/live/cove-chat-ab2026.duckdns.org/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/cove-chat-ab2026.duckdns.org/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;

    # 25MB app limit + overhead
    client_max_body_size 30m;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;

        # WebSocket / Socket.IO upgrade
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;

        # Sanitized forwarding headers (trusted by app only from loopback)
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;

        proxy_read_timeout 60s;
        proxy_send_timeout 60s;
        proxy_connect_timeout 10s;
        proxy_buffering off;
    }
}
```

### Actual tests executed
- `npx jest --runInBand tests/production-compat.test.js` — **5 passed, 0 failed**.
- `npx jest --runInBand` (full regression) — **158 passed, 0 failed, 0 skipped** (13 suites).
- Browser QA: **not executed** in this environment (requires running isolated server + Chrome/CDP with `QA_ISOLATED_DB=1`); QA script now refuses non-isolated runs.

### Remaining blockers / manual EC2 steps (not performed)
- Set `TRUST_PROXY=loopback` in production `.env` (and restart PM2). Without it, secure cookies/origin/proto behind Nginx will be wrong.
- Install/configure Nginx + certbot for `cove-chat-ab2026.duckdns.org` only; do not touch Expense Tracker.
- Confirm S3 IAM role allows `s3:PutObject/GetObject/DeleteObject` on bucket objects (no public bucket policy).
- Real browser QA over HTTPS domain and real S3 upload/download verification not run here.
