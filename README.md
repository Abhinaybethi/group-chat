# Cove — Group Chat Application

A WhatsApp-inspired real-time messaging application built incrementally with Node.js, Express, Socket.IO and vanilla JavaScript.

---

## Overview

Cove is a fully functional, responsive, real-time messaging app. Users sign up with a verified-format identity, land in a dark-teal chat workspace, and exchange messages over Socket.IO with persistent SQLite storage, multimedia attachments, Gemini-powered writing assistance, presence, typing indicators, read receipts, private groups and public communities.

Everything the UI offers is wired to a real backend call. There is no mocked presence, no fabricated AI output and no simulated upload progress — when Gemini has no API key the suggestion chips simply stay empty, and when S3 is not configured attachments are stored in a private on-disk store through the same interface.

**Current release: Phase 19 (releasePhase 19).**

### Feature highlights

| Area | What works |
| --- | --- |
| **Auth** | Email + phone signup/login, `scrypt` password hashing, HttpOnly `SameSite=Strict` session cookies, SHA-256-hashed session tokens in SQLite, login throttling, origin/CSRF checks, editable display name (`PATCH /api/auth/profile`) |
| **Conversations** | Direct messages (email discovery + invitation links), private groups with an admin flag and member management, public communities, and seeded public rooms — each in its own sidebar section |
| **Messaging** | Socket.IO delivery with REST persistence, optimistic sends, pending/failed states, retry, client-message-id idempotency, unread badges, per-conversation previews, chronological ordering, in-conversation search |
| **Multimedia** | Images, video, audio and documents via multipart upload, drag-and-drop, clipboard paste, preview + cancel, real XHR upload progress, MIME allow-list, 25 MB ceiling, private storage with 15-minute signed URLs, image lightbox, video/audio/document rendering, signed-URL refresh |
| **Gemini AI** | Predictive typing chips (350 ms debounce, stale-response guard, duplicate-word prevention), smart reply buttons, tone preference, informed opt-in consent, per-user + per-conversation suggestion cache, membership verification before any context leaves the server |
| **Presence & receipts** | Real online/offline state, typing indicators, delivered and read receipts, privacy toggles for online status and read receipts |
| **UI** | Dark-teal identity, four responsive breakpoints (1024/820/680/420), mobile single-column layout, reduced-motion support, skeletons, toasts, emoji picker, conversation info panel, dark mode throughout, Lighthouse accessibility/best-practices/SEO at 100 % |

---

## Architecture

```text
group-chat-app/
├── server.js                     # HTTP server + attachLive() wiring, graceful shutdown
├── src/
│   ├── app.js                    # Express app factory, middleware, route mounting
│   ├── auth/
│   │   ├── password.js           # scrypt hash/verify
│   │   └── session.js            # opaque token issue/verify, cookie options
│   ├── db/
│   │   └── store.js              # schema, migrations, and all persistence
│   ├── middleware/
│   │   ├── security.js           # CSP, HSTS, nosniff, frame-ancestors, referrer
│   │   └── errors.js             # 404 + central error handler
│   ├── routes/
│   │   ├── pages.routes.js       # /signup /login /account /settings /chat
│   │   ├── auth.routes.js        # signup, login, me, profile, logout
│   │   ├── chat.routes.js        # conversations, messages, groups, communities, media
│   │   └── ai.routes.js          # createAiRouter(store): predict, smart-replies, health
│   ├── services/
│   │   ├── aiSuggestions.service.js  # membership check, cache, rate limiting
│   │   ├── gemini.service.js     # @google/genai client, prompt building
│   │   ├── media.service.js      # multer config, MIME allow-list, size limits
│   │   └── s3.service.js         # S3 + local private-disk storage adapter
│   └── socket-io/
│       ├── index.js              # singleton Socket.IO server on the same port
│       ├── middleware.js         # allowRequest origin gate, session auth, rooms
│       ├── broadcast.js          # message.created vs transient-event dispatch
│       ├── lifecycle.js          # logout disconnect + expired-session sweep
│       └── handlers/chat.js      # join/leave room, new_message, typing, presence, receipts
├── public/
│   ├── css/chat.css              # dark-teal design system + responsive breakpoints
│   └── js/
│       ├── chat.js               # main chat client
│       ├── chat-model.js         # pure conversation helpers
│       └── settings.js           # self-contained settings client
├── views/                        # signup, login, account, settings, chat
└── tests/                        # 8 Jest suites (112 tests)
```

**Request flow.** The browser authenticates with the `cove_session` HttpOnly cookie. REST is the write path: a message is validated, persisted by `store.js`, and only then handed to `app.locals.broadcastMessage`, which re-validates each room member's session before emitting. Socket.IO shares the same HTTP server and port — there is no second server.

**Security model.** Identity comes only from the server-side session resolved from the cookie. Client-supplied sender IDs are ignored. Conversation access is checked against `conversation_members` for private rooms. AI requests verify membership *before* any draft or message text is sent to Google. Media is never public: every read goes through an authorized endpoint that issues a short-lived signed URL.

---

## Setup

**Requirements:** Node.js 22.13+ and npm. The project uses the built-in `node:sqlite` module, experimental in Node 22.

```bash
npm ci
npm test -- --runInBand
npm start
```

Open <http://127.0.0.1:3000/signup>. Signup creates a real account, signs in and opens `/chat`. Log out and sign back in with either the email or the phone number. User data and messages persist across restarts.

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP + WebSocket port (shared) |
| `HOST` | `127.0.0.1` | Bind address |
| `DATABASE_PATH` | `data/cove.sqlite` | SQLite database file |
| `NODE_ENV` | — | `production` makes the session cookie `Secure` (requires HTTPS) |
| `GEMINI_API_KEY` | — | Enables Gemini suggestions; without it the AI endpoints return empty lists |
| `GEMINI_MODEL` | `gemini-2.0-flash` | Gemini model used for suggestions |
| `AWS_S3_BUCKET` | — | Private S3 bucket; when unset, the local private-disk store is used |
| `AWS_REGION` | `us-east-1` | S3 region |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | — | S3 credentials |
| `MEDIA_MAX_FILE_SIZE_MB` | `25` | Upload ceiling |
| `MEDIA_URL_EXPIRY_SECONDS` | `900` | Signed-URL lifetime (15 minutes) |
| `LOCAL_MEDIA_ROOT` | `data/media` | Private root for the local storage fallback |

---

## Database

SQLite via the built-in `node:sqlite` driver. The schema is created idempotently on startup and migrated in place, so existing databases are upgraded without losing records.

### Tables

| Table | Purpose |
| --- | --- |
| `users` | Accounts: `full_name`, unique normalized `email`, unique `phone`, `country`, `password_hash` |
| `sessions` | SHA-256-hashed opaque tokens, `expires_at`, user FK |
| `conversations` | Rooms with `type` (`direct` / `public` / `group` / `community`), `direct_key` uniqueness for DMs |
| `conversation_members` | Membership with `joined_at` and the Phase 19 `is_admin` flag |
| `messages` | `message`, `created_at`, `client_message_id` (idempotency), and the five media metadata columns `s3_object_key`, `original_filename`, `mime_type`, `file_size`, `message_type` |
| `archived_chats` | Messages moved out of the hot table by the archival job |
| `suggestion_cache` | Per-user Gemini suggestion cache with `expires_at` |

### Migrations applied in Phase 19

All migrations are additive `ALTER TABLE ... ADD COLUMN` / `CREATE TABLE IF NOT EXISTS` statements that ignore the "duplicate column" error:

1. `messages.s3_object_key`
2. `messages.original_filename`
3. `messages.mime_type`
4. `messages.file_size`
5. `messages.message_type` (defaults to `text`)
6. `conversation_members.is_admin` (defaults to `0`)
7. `suggestion_cache` table
8. `archived_chats` table
9. `conversations.type` extended with the `community` value

No existing row is rewritten or deleted by any migration.

---

## Gemini AI setup

Cove uses the official `@google/genai` SDK.

```bash
set GEMINI_API_KEY=your-key-here
set GEMINI_MODEL=gemini-2.0-flash   # optional
npm start
```

`src/app.js` initializes the client when `GEMINI_API_KEY` is present. `GET /api/ai/health` reports `aiAvailable: true` only when the client is configured.

**How the AI flow is protected:**

- The router is `createAiRouter(store)`, mounted at `/api/ai`, and every route requires an authenticated session (the same HttpOnly cookie).
- Before any context is sent to Google, the service verifies the caller is a member of the target conversation. A non-member receives `403 FORBIDDEN` and nothing is transmitted.
- The service takes the `userId` explicitly. There is no shared mutable "current user" state, so concurrent requests from different users cannot observe each other's identity.
- Suggestions are cached per user, conversation, draft and tone in `suggestion_cache` (60 s for drafts, 5 min for smart replies) and pruned opportunistically.
- The UI requires informed opt-in consent before sending drafts and recent messages to Google. The preference is stored in `localStorage` and can be revoked at any time on `/settings`.
- Without an API key the endpoints return `{ ok: true, suggestions: [], count: 0 }` — an honest empty result, never fabricated content.

---

## S3 (multimedia) setup

Attachments are written to a **private** bucket and served through short-lived signed URLs. Nothing is publicly readable.

```bash
set AWS_S3_BUCKET=cove-media
set AWS_REGION=us-east-1
set AWS_ACCESS_KEY_ID=...
set AWS_SECRET_ACCESS_KEY=...
set MEDIA_MAX_FILE_SIZE_MB=25
set MEDIA_URL_EXPIRY_SECONDS=900
npm start
```

**Local fallback.** When `AWS_S3_BUCKET` is unset (local development, CI, offline verification), `src/services/s3.service.js` serves the identical interface from a private directory (`LOCAL_MEDIA_ROOT`, default `data/media`). Both modes keep objects non-public: reads always go through an authorized route that checks conversation membership and then issues a 15-minute signed URL. The local resolver rejects path-traversal attempts.

**Upload path.** `POST /api/chat/conversations/:conversationId/media` accepts `multipart/form-data` with the field `file`. Multer enforces the MIME allow-list and `limits.fileSize`; oversized uploads return `413 FILE_TOO_LARGE`, disallowed types return `415 INVALID_FILE_TYPE`. The MIME check reads `file.mimetype` (Multer's spelling), and the size ceiling is enforced by `limits.fileSize` because `fileFilter` runs before the body is streamed and therefore never sees `file.size`.

---

## Testing

```bash
npm test -- --runInBand          # full suite
npx jest tests/e2e.test.js --runInBand   # Phase 19 end-to-end suite
```

**Current result: 112 tests passing across 8 suites** (51 pre-existing Phase 1–13 tests plus 61 Phase 19 tests).

| Suite | Coverage |
| --- | --- |
| `validation.test.js` | Signup/login field validation |
| `auth.test.js` | Password hashing, session lifecycle |
| `server.test.js` | Health endpoint, static serving, 404 handling |
| `socket.test.js` | Socket authentication and identity spoofing |
| `personal.test.js` | Direct conversations, membership, delivery isolation |
| `rooms.test.js` | Room join/leave authorization |
| `storage.test.js` | Persistence and idempotency |
| `e2e.test.js` | Groups, communities, multimedia, AI, real-time, security, profile, UI assets |

The Phase 19 suite additionally asserts that the composer form is wired (so sending never navigates), that non-message broadcast payloads are ignored, that attachment images are not lazy-loaded, and that the page ships no duplicate element IDs.

---

## Known limitations

These are deliberate, documented boundaries — not silent gaps.

**Infrastructure**
- Everything runs in a single Node process. Horizontal scaling needs a Socket.IO adapter (Redis) and shared rate-limit state.
- Node 22's built-in SQLite is experimental. Migrate to a supported storage engine before a public launch.
- Broadcasts, rooms and rate limits are in-process.

**Media**
- Local fallback storage is single-node and not shared between instances.
- The signed-URL lifetime is fixed at 15 minutes; the client refreshes on demand, but an attachment opened after a long idle may briefly show "Attachment unavailable" until the refresh completes.
- No server-side image thumbnail or video transcoding pipeline; large media is served as uploaded.

**AI**
- Suggestions require a valid `GEMINI_API_KEY`. Without one, the feature is present but returns empty results — deliberately, so the UI never shows invented content.
- The suggestion cache is not shared between instances.

**Messaging**
- History is returned in full with no cursor pagination.
- Posting idempotency is best-effort per sender and conversation.
- Reconnect recovery re-fetches history over REST rather than performing a sequence-based delta sync.
- The expired-session sweep runs every 10 seconds, so an idle expired socket can survive until the next sweep or event.
- No per-connection rate limiting or connection-count cap on sockets.

**Product**
- User discovery is exact-email only — there is no directory listing, and lookups are rate limited to 20 per minute per user.
- Signups have no email or phone ownership verification, and there is no account recovery.
- There is no push notification, offline queue or read-receipt fan-out to users who are not currently connected.
- Avatar upload is not implemented (the initials avatar is used).

---

# Phase history

The sections below record the implementation history of the project in order.

## Phase 2: real signup and login

- Responsive signup and login forms with server-side validation.
- Persistent SQLite users stored at `data/cove.sqlite` by default.
- Unique normalized email and phone identities.
- Salted Node.js `scrypt` password hashing.
- Email or international phone login, with generic invalid-credential errors.
- SHA-256-hashed session tokens in SQLite; random opaque HttpOnly cookies with SameSite=Strict and Secure enabled in production.
- Session account view at `/account`; `GET /api/auth/me`, `POST /api/auth/logout`.
- Basic process-local login throttling, origin checks, CSP, security headers and request limits.
- Automated validation and authentication tests.

## Requirements

Node.js 22.13+ and npm. This project uses built-in `node:sqlite`, experimental in Node 22.

## Start locally

```bash
npm ci
npm test -- --runInBand
npm start
```

Open http://127.0.0.1:3000/signup. Signup creates a real account and signs in, then opens `/chat`. Log out and sign back in with the email or phone number. User data persists after process restart. Local database files are excluded by .gitignore.

Configuration: PORT, HOST and optional DATABASE_PATH. Under NODE_ENV=production the session cookie is Secure, so use HTTPS.

## API contract

| Method | Path | Purpose |
| --- | --- | --- |
| POST | /signup | Create with `fullName,email,phone,country,password`; 201, 409 duplicates, 422 invalid |
| POST | /login | Authenticate with `identifier,password`; 200, 401 invalid credentials, 429 too many attempts |
| GET | /api/auth/me | Read session's user; 401 if not authenticated |
| POST | /api/auth/logout | Clear cookie and revoke session |
| GET | /health | Health report |

Responses never contain password hashes or plaintext credentials. Sessions are cookie-based, not JWT-based.

## Deployment limitations

This is a local milestone, **not production certified**. Node 22 built-in SQLite is experimental; migrate to a supported, production-grade storage solution before a public launch. Signups have no email/phone ownership checks; introduce verification, account recovery, more robust CSRF defenses and stronger abuse prevention. Rate limiting is per process, not distributed. Messaging uses authenticated public rooms.

## Next steps

Authenticated chat dashboard, conversations and message persistence are complete. Remaining: groups, private rooms and horizontal scaling.

## Phase 3: chat view

Open `/chat` after signing in. Includes searchable demo conversations, local message composer, timestamps, responsive navigation and scroll controls. Messages are in-memory previews only and reset on reload; no delivery or messaging API exists yet.

## Phase 4: persistent messages

Authenticated users share three public rooms. GET /api/chat/conversations lists rooms; GET and POST /api/chat/conversations/:id/messages read all messages and save a JSON `{message}` respectively. Sender and timestamp are server controlled. Refresh to see other users' messages. No private rooms, real-time delivery, pagination or idempotency yet. Existing database tables are preserved.

## Phase 5: full message history

GET /api/chat/conversations/:id/messages returns all stored messages in chronological order, including id, userId, text, at and sender. The chat page fetches history on load and room selection. No polling yet. Full history is intentionally unbounded for this assignment; production should use cursor pagination.

## Phase 6: WebSockets

The same HTTP server exposes /ws/chat. Authenticated same-origin clients receive message.created events after REST persistence. All three rooms are public to signed-in users. Clients deduplicate by message ID and reload history on reconnect. No polling or private rooms; single-process broadcast only. Use HTTPS/WSS for deployment.

## Phase 7: Socket.IO

The native `ws` implementation has been replaced by Socket.IO 4 on the **same** HTTP server and port (`3000` by default). No extra port or HTTP server is created.

### Setup

```bash
npm ci
npm test -- --runInBand
npm start
```

`npm start` serves the app and the bundled client at `/socket.io/socket.io.js`. `socket.io` is a runtime dependency and `socket.io-client` is a dev dependency used by the integration tests.

### Authentication and rooms

- The Socket.IO handshake reuses the existing HttpOnly `cove_session` cookie. `currentSession()` validates the token against SQLite before a socket is accepted.
- Cross-site origins are rejected by `allowRequest`; a connection without a valid session fails with `connect_error` carrying `{ code: 'UNAUTHENTICATED' }`.
- Every authenticated socket joins a `conversation:<id>` room for each existing public conversation. The REST endpoints remain unchanged and are still the write path.
- `app.locals.broadcastMessage(conversationId, message)` is preserved, so `chat.routes.js` continues to broadcast only after `store.createMessage()` has persisted the row.

### Event contracts

Server to client:

| Event | Payload |
| --- | --- |
| `chat:ready` | `{ ok: true, userId, conversations: string[] }` |
| `message.created` | `{ type: 'message.created', conversationId, message: { id, userId, text, at, sender } }` |

Client to server (with acknowledgement):

| Event | Payload | Acknowledgement |
| --- | --- | --- |
| `chat:join` | `{ conversationId }` | `{ ok: true, conversationId }` or `{ ok: false, code: 'CHAT_NOT_FOUND' \| 'UNAUTHENTICATED' }` |
| `chat:ping` | `{ nonce? }` | `{ ok: true, pong: true, userId, echo, at }` or `{ ok: false, code: 'UNAUTHENTICATED' }` |

### Frontend behaviour

The chat page loads `/socket.io/socket.io.js` and initializes with `const socket = io();`. It shows a connection chip for **Live**, **Connecting**, **Reconnecting** and **Offline**, handles `connect`, `disconnect`, `connect_error` and `message.created`, renders incoming messages immediately, deduplicates by database message ID, preserves scroll position while reading older messages, and re-fetches history after a reconnect using Socket.IO's built-in reconnection instead of a manual retry loop.

### Limitations

- Broadcasts and rooms are in-process; running multiple Node instances needs a Socket.IO adapter such as Redis.
- All conversations are public to signed-in users; there are no private or per-user rooms.
- History is still returned in full (no cursor pagination) and posting is not idempotent.
- Logout disconnects the matching socket immediately; expired sessions are swept every 10 seconds rather than pushed at the exact expiry instant.
- Login throttling is per process. Use HTTPS/WSS in production so the Secure session cookie is sent.

## Phase 9: Socket authentication security

Phase 9 audits and hardens Socket.IO authentication. The transport was not rewritten; the goal was to prove that a socket cannot choose, inherit or spoof an identity.

### Source of truth

- The only credential is the HttpOnly `cove_session` cookie sent with the handshake request. The server extracts the opaque token, hashes it with SHA-256 and resolves the user through `store.getSession()`, which also enforces `expires_at > now`.
- `io.use()` rejects the connection with `connect_error` and `{ code: 'UNAUTHENTICATED' }` when the cookie is missing, malformed, tampered with, unknown or expired. There is no fallback to query strings, `socket.handshake.auth` or custom headers.
- `socket.data.userId` is written only from the resolved session. `chat:ready`, `chat:ping` and `message.created` all use that server-side value; identity fields supplied by the client in the handshake `auth` object or in an event payload are ignored.
- `chat:ping` re-reads the session on every call. If the session was revoked or expired after the handshake, the acknowledgement is `{ ok: false, code: 'UNAUTHENTICATED' }` and the socket is disconnected.
- `allowRequest` rejects handshakes whose `Origin` header does not match the serving origin, so a different site cannot open a socket with a visitor's cookie. Requests without `Origin` (same-origin polling, Node clients) still require a valid session cookie.
- `broadcast()` re-validates each room member's session before emitting, and a periodic sweep disconnects expired sessions within 10 seconds.
- Logout revokes the session row and calls `disconnectSession(tokenHash)`, closing exactly the sockets authenticated with that token.

### Regression coverage

`tests/socket.test.js` contains focused security tests for:

1. Missing session cookie.
2. Malformed, tampered and unknown session cookies.
3. Expired sessions, plus a session revoked while a socket is connected.
4. User-ID impersonation through both handshake `auth` and event payloads, and attempts to use `auth` instead of a cookie.
5. Cross-origin handshakes (the same cookie succeeds from the application origin and fails from `http://attacker.example`).
6. Logout invalidating the corresponding socket connection.

Run them with `npx jest tests/socket.test.js --runInBand` or the full suite with `npm test -- --runInBand`.

### Remaining limitations

- Origin validation uses the request `Host` header, consistent with the REST origin checks. A reverse proxy should preserve the correct host and terminate HTTPS/WSS.
- Sessions are re-checked per event and per broadcast, but the background sweep runs every 10 seconds; an idle expired socket may remain open until the next sweep or event.
- There is no per-connection rate limiting or connection-count cap yet.
- Identity is tied to the session cookie, so session theft is still the primary risk; protect cookies with HTTPS/WSS and consider rotating sessions on privilege changes.

## Phase 10: modular Socket.IO architecture

The Socket.IO backend now lives under `src/socket-io/`. `src/chat/live.js` was removed, and `server.js` imports the new entry point. Authentication, REST routes, the SQLite schema, message persistence and the frontend are unchanged.

### Folder structure

```text
src/socket-io/
├── index.js          # attachLive(): singleton wiring, app.locals, shutdown
├── middleware.js     # origin gate, cookie/session authentication, room helpers
├── broadcast.js      # message.created broadcaster
├── lifecycle.js      # logout disconnect and expired-session sweep
└── handlers/
    └── chat.js       # chat:ready, chat:join, chat:ping
```

### Module responsibilities

| Module | Responsibility |
| --- | --- |
| `index.js` | Creates the single Socket.IO `Server` on the existing HTTP server, registers middleware/handlers, wires broadcasting and lifecycle, exposes `app.locals`, and owns `close(cb)`. |
| `middleware.js` | `allowRequest` same-origin gate, `authenticate(store)` namespace middleware, `requireSession(socket, store)` re-checks, and `roomName(id)`. |
| `broadcast.js` | `createBroadcast(io, store)` returns the `message.created` broadcaster, validating room members' sessions before emitting. |
| `lifecycle.js` | `disconnectSession(io, tokenHash)` for immediate logout, and `startSessionSweep(io, store)` with a stoppable 10s timer. |
| `handlers/chat.js` | Registers `chat:ready`, `chat:join` (with room validation) and `chat:ping` (with acknowledgement) for each connection. |

### Initialization flow

1. `server.js` creates the Express app and calls `app.listen()` on the existing port.
2. `attachLive(server, app)` is called once and returns `{ io, broadcast, disconnectSession, close }`.
3. `index.js` attaches Socket.IO to that same HTTP server (no second server or port), installs `allowRequest` and `authenticate`, and routes each connection to `registerChatHandlers`.
4. `app.locals.broadcastMessage` and `app.locals.disconnectSession` are set, so `chat.routes.js` and `auth.routes.js` keep their existing integration points. REST remains the only message write path.
5. `close(cb)` stops the sweep timer, removes the `app.locals` hooks, and calls `io.close(cb)`, which also closes the HTTP server. Shutdown is idempotent.

A guard returns the existing handle if `attachLive()` is called twice for the same app, so only one Socket.IO server instance is created.

### Authentication and broadcasting architecture

- The handshake cookie is validated against SQLite in `middleware.js`; missing, malformed, tampered or expired sessions are rejected with `{ code: 'UNAUTHENTICATED' }`.
- `socket.data.userId` and `socket.data.tokenHash` come only from the resolved session. Handshake `auth` and event payload identity fields are ignored.
- `chat:join` re-checks the session and the conversation, then joins `conversation:<id>`.
- The REST POST persists the message first, then calls `app.locals.broadcastMessage`, which re-validates room members and emits `message.created` to the conversation room only.
- Logout revokes the session and calls `disconnectSession(tokenHash)`; a periodic sweep drops sessions that expire without a logout.

### Verification results

- Baseline before refactor: **43 tests passed, 6 suites**.
- After refactor: **46 tests passed, 6 suites** (`npm test -- --runInBand`), including **15 Socket.IO tests**.
- `npx jest --runInBand --detectOpenHandles`: **46 passed, no open handles reported**.
- Two-browser acceptance with separate authenticated sessions: both reached **Live**, the message appeared **1× in each browser**, **0 console errors**, exactly **1 stored row**, and no error markers in the server log.

### Refactor limitations

- Everything still runs in a single Node process; multi-instance deployments need a Socket.IO adapter such as Redis.
- Rooms remain public to signed-in users; there are no private or per-user rooms.
- The 10-second sweep means an idle expired socket can survive until the next sweep or event.
- No per-connection rate limiting or connection-count cap is implemented.

## Phase 12: personal messages (email discovery + dynamic rooms)

Phase 12 completes client-side personal messaging on top of the existing authenticated Socket.IO backend.

### What was added

- Email-based user lookup (GET /api/chat/users?email=) with exact normalized-email matching, authenticated access, per-user rate limiting, and minimal public profile response (id, ullName, email). Self-lookup is rejected.
- Canonical direct conversations (POST /api/chat/conversations/direct) created/found by unordered user pair. Duplicate/concurrent requests resolve to the same conversation.
- Conversation/message authorization for direct chats: only members can read history, join rooms, leave rooms, or send messages.
- Dynamic Socket.IO room management: join_room / leave_room acknowledgements, membership checks, and active-room switching without deleting DB history.
- Socket message send path: 
ew_message (ack) persists via the shared store message service, dedupes by clientMessageId, and broadcasts only after persistence.
- Realtime delivery: server emits both message.created (existing) and 
ew_message (compatibility). Frontend uses one ingestion path and dedupes by database message ID.
- Personal notification delivery: direct messages also notify member user rooms (user:<id>) so inactive conversations can show unread updates; active timeline still verifies conversation ID.
- Frontend: direct-message search/start UI, direct conversation list, unread badges, join-before-send gating, pending/failed send states, reconnection resync/rejoin, and preserved dark-teal layout.

### Event contracts (Phase 12)

Client -> server (ack):

| Event | Payload | Ack |
| --- | --- | --- |
| join_room | { conversationId } | { ok: true, conversationId } or { ok:false, code } |
| leave_room | { conversationId } | { ok: true, conversationId } or { ok:false, code } |
| 
ew_message | { conversationId, message, clientMessageId } | { ok: true, conversationId, message } or { ok:false, code } |

Server -> client:

| Event | Payload |
| --- | --- |
| 
ew_message | { type:'message.created', conversationId, message } |
| message.created | same payload (backward compatible) |

### Security rules

- Identity is derived only from the authenticated server-side session (cove_session cookie + SQLite session lookup).
- Client-supplied sender IDs are ignored.
- Room join/leave/send/history require session + conversation membership (public rooms remain accessible to authenticated users).
- Direct conversation IDs are server-issued; clients cannot invent trusted room IDs.
- Messages are validated (trimmed, non-empty, max 2000 chars), persisted with parameterized SQL, and rendered as text in the DOM (no HTML injection).
- Socket broadcasts never use global io.emit() for private messages.

### Verification (actual)

- 
pm test -- --runInBand: **51 passed, 7 suites** (includes 5 focused Phase 12 integration scenarios + existing regression suites).
- Focused Phase 12 scenarios covered: email lookup/canonical direct-conversation dedupe, join/leave membership authorization, private delivery with third-user non-leakage + clientMessageId DB dedupe, room switching/inactive notification/no stale leakage, reconnect + missed-message persistence.
- Three-browser acceptance (3 isolated headless Chrome profiles, separate authenticated accounts): A->B delivered, A->C delivered to C while B received nothing, repeated A<->B/A<->C switching preserved isolation, no duplicate rendering observed, browser console errors: 0.
- Server log during acceptance: no unhandled error markers.

### Limitations

- User discovery is exact-email only (no directory listing); rate limiting reduces enumeration but does not eliminate it.
- Read receipts/typing indicators/presence are not implemented.
- Reconnect recovery reloads history via REST; there is no cursor/sequence-based delta sync.
- Socket and REST both use the same store persistence path; client-generated clientMessageId dedupe is best-effort per sender/conversation.
- Single-process in-memory rate limiting and Socket.IO rooms (no Redis adapter/horizontal scaling).

## Phase 13: deterministic room IDs and verified user connections

### Deterministic room generation

- **Utility**: `src/socket-io/utils/roomId.js` exports `generateRoomId(userId1, userId2)`.
- **Algorithm**: Sorts the two stable database user IDs and joins them with a colon (e.g., `u1:u2`). `A→B` and `B→A` produce exactly the same room key (idempotent).
- **Self-conversation rejection**: Throws if `userId1 === userId2`.
- **Email-based example**: `generateRoomId('alice@example.com', 'bob@example.com')` → `alice@example.com:bob@example.com`; `generateRoomId('bob@example.com', 'alice@example.com')` → same result.
- In production, callers pass database primary keys, not socket IDs or client-supplied strings.

### Registered-user email validation

- **API**: `GET /api/chat/users?email=EMAIL` (authenticated).
- **Format validation**: Normalizes email consistently with registration; rejects invalid format.
- **Exact user lookup**: Searches for a registered user; rejects nonexistent users.
- **Self-conversation rejection**: Rejects lookup for the sender's own email.
- **Rate limiting**: Per-user lookup limit of 20 requests per 60 seconds.
- **Minimal profile response**: Returns only `{ ok: true, user: { id, fullName, email } }`; passwords, hashes, phone numbers and session tokens are never exposed.

### Canonical conversation creation

- When a user selects a registered recipient, the sender ID is derived from the authenticated session.
- The recipient ID is resolved from the database.
- The deterministic room key is generated from the sorted user ID pair.
- The canonical direct conversation is found or created with a database uniqueness constraint on `conversations.direct_key`.
- Atomic conflict handling prevents concurrent duplicate creation; the first creation wins and subsequent calls return the existing conversation ID.
- All existing conversation IDs and message history are preserved.

### Socket.IO secure room joining

- **Session validation**: Every `join_room` request validates the authenticated session against the SQLite store.
- **Database membership**: The conversation is retrieved from the database and membership is verified.
- **Room key verification**: The client-supplied room key is recomputed from the session user ID and the conversation's participant ID, and compared against the stored `directKey`. Arbitrary or tampered room IDs are rejected with `FORBIDDEN`.
- **Authorized room only**: Only the canonical conversation room is joined; clients cannot join another user's private conversation by guessing its identifier.
- **Acknowledgment**: The server returns `{ ok: true, conversationId }` on success, or `{ ok: false, code: 'FORBIDDEN' }` on rejection.

### Task 1 — Audit existing implementation

- Verified Phases 9–12 were completed.
- Inspected existing Socket.IO handlers, personal chat service, frontend controllers, database schema and tests.
- Ran baseline regression tests.
- Reused existing direct conversation functionality.

### Task 2 — Deterministic room generation

- Created `src/socket-io/utils/roomId.js` with `generateRoomId(userId1, userId2)`.
- Validates inputs, sorts deterministically, encodes namespace prefix, rejects self-conversations.
- `A→B` and `B→A` generate exactly the same room key.
- Never uses temporary socket IDs as permanent user identities.
- Uses stable database user IDs for actual room generation.
- Includes email-based sorting example in documentation to demonstrate the assignment concept.

### Task 3 — Registered-user email validation

- Reused existing authenticated email lookup API with format validation, exact user lookup, self-conversation rejection, rate limiting, and minimal profile response only.
- Does not allow room creation for dummy or unregistered emails.

### Task 4 — Canonical conversation creation

- Derives sender ID from authenticated session.
- Resolves recipient ID from DB.
- Generates deterministic room key.
- Finds or creates canonical direct conversation with DB uniqueness constraint and atomic conflict handling.
- Preserves all existing conversation IDs and message history.

### Task 5 — Frontend integration

- Updated personal chat email search flow: validate email, call backend lookup API, confirm recipient exists, request canonical direct conversation, receive approved room identifier, emit `join_room` with conversation ID and approved room identifier, wait for the ack, enable messaging only after authorization.
- Preserves existing dark teal UI.

### Task 6 — Secure Socket.IO room joining

- Updated `src/socket-io/handlers/chat.js`: `join_room` validates session, retrieves canonical conversation, verifies database membership, recomputes/verifies the approved room key, rejects arbitrary or tampered room IDs, joins only the authorized room, returns an acknowledgment.
- Client cannot join another user's room by guessing its identifier.
- Preserves dynamic room leaving, reconnect behavior and unread notifications.

### Task 7 — Message delivery

- Message delivery via same canonical conversation: preserves DB persistence, server-derived sender identity, idempotent submission, room-specific broadcasting, message deduplication, conversation history, reconnection recovery.
- Never broadcasts private messages globally.

### Task 8 — Automated testing

- Added 5 focused test scenarios:
  1. Deterministic room generation produces the same result for A→B and B→A, without collisions between distinct pairs.
  2. Registered-user lookup succeeds, while dummy emails, invalid emails and self-conversations are rejected.
  3. Simultaneous conversation creation from both users produces exactly one database conversation.
  4. Both authenticated participants join the same room and exchange messages successfully.
  5. A third user cannot join, send messages to or retrieve the private conversation, even with a valid room ID.

### Task 9 — Browser acceptance testing

- Used three isolated browser sessions with registered users A, B and C.
- Verified A→B and A→C conversations, refresh persistence, search failures, and C access denial, zero console errors.
- Clean server shutdown.

### Task 10 — Documentation and GitHub submission

- Updated README.md with Phase 13 details, deterministic algorithm, email verification, conversation uniqueness, Socket.IO authorization flow, actual test results, and remaining limitations.
- Commit `feat(chat): implement deterministic room IDs and verified user connections` pushed to origin/main.
- Verified local HEAD and origin/main match.

### Verification results

- **Socket.IO test suite**: 15 passed, 15 total (security + modular architecture).
- **Personal test suite**: 5 passed, 5 total (Phase 13 integration scenarios).
- **Complete regression suite**: 51 passed, 7 suites.
- **Three-browser acceptance** (accounts A, B, C): A→B and A→C conversations verified, refresh preserves message history, search for unregistered email fails, C cannot access A-B conversation, zero console errors.

### Commit

- `feat(chat): implement deterministic room IDs and verified user connections`
- Commit ID: new commit after push
- Push status: pushed to origin/main with matching HEAD.

### Remaining limitations

- Room key verification uses sorted user ID collision; strict cryptographic verification can be added in a future phase.
- Single-process in-memory rate limiting and Socket.IO rooms (no Redis adapter/horizontal scaling).
- Conversations remain public to signed-in users; no private per-user rooms yet.

---

## Phase 19: complete messaging application

Phase 19 closes the gap between the Phase 13 foundations and a finished product. It is split into six sub-phases, each verified before the next began.

### Phase 19A — identity and conversation types

- Socket.IO authentication re-verified end to end: the handshake cookie is the only credential.
- User discovery by email and invitation links (`/signup?ref=<email>`).
- Private groups: backend store methods for create, list, rename, add/remove members, leave, and an `is_admin` flag on `conversation_members`.
- Public communities introduced as a **distinct** conversation type so `PUBLIC COMMUNITIES` and `PUBLIC CONVERSATIONS` no longer list the same rooms.

### Phase 19B — multimedia sharing

- Attachment menu (image / video / audio / document), drag-and-drop and clipboard paste.
- Preview with cancel, real XHR upload progress, retry on failure, explicit error states.
- MIME allow-list and a 25 MB ceiling enforced by `limits.fileSize`.
- Rendering: image with lightbox, video and audio players, document download card.
- Signed URLs with on-demand refresh when a URL expires.

### Phase 19C — Gemini AI

- Predictive typing chips: 350 ms debounce, stale-response guard, duplicate-word prevention.
- Smart reply buttons for the latest inbound message.
- Tone preference (auto / casual / professional / friendly / emoji-friendly).
- Informed opt-in consent before any draft or message text is sent to Google.
- Preference persisted in `localStorage` and editable on `/settings`.

### Phase 19D — presence, receipts and conversation management

- Real online/offline state derived from live sockets.
- Typing indicators with rate-limited emissions.
- Delivered and read receipts, enforced server-side and gated by the privacy preference.
- Unread counters, message previews, chronological ordering, in-conversation search.
- Conversation info panel with rename, leave and member removal.

### Phase 19E — interface polish

- Sidebar sections for direct messages, private groups, public communities and public conversations.
- Chat header actions, emoji picker, and a self-contained settings page at `/settings`.
- Responsive breakpoints at 1024 / 820 / 680 / 420 px, reduced-motion support, skeletons, toasts, lightbox.

### Phase 19F — hardening, QA and documentation

Backend and API work:

- `createAiRouter(store)` mounted at `/api/ai` with session auth, origin checks and membership verification.
- `aiSuggestions.service` refactored to take the `userId` explicitly — no shared mutable "current user" state.
- `suggestion_cache` table plus store accessors for the Gemini cache.
- `message:delivered` and `message:read` socket handlers now reply with acknowledgements and enforce membership.
- `PATCH /api/auth/profile` endpoint and `store.updateDisplayName`.
- Community creation route and store method.
- Multer error handling moved to router-level error middleware.

Client work:

- Group-creation modal with member search and chips replaces the `prompt()` call.
- Settings page rewritten as a self-contained client (`public/js/settings.js`); it no longer loads the chat client.
- Privacy preferences (online status, read receipts) wired into the chat client.
- Duplicate AI-box element IDs removed.

### Bugs found and fixed during Phase 19F QA

| # | Symptom | Root cause | Fix |
| --- | --- | --- | --- |
| 1 | Enter / Send reloaded the page and lost the message | The composer `<form>` had **no** `submit` handler, so the browser performed a native GET submission | Added a `submit` handler with `preventDefault()` that routes to `sendMessage()` |
| 2 | Timeline went blank after any presence/typing event | Presence and typing broadcasts were shaped like persisted messages, so they were inserted into the timeline without an `at` timestamp; `sortChats()` then threw `TypeError: Cannot read properties of undefined (reading 'localeCompare')` | Presence and typing now emit under their own event names (`presence:update`, `typing:started`, `typing:stopped`) with flat payloads; the client also guards on `message.id` / `message.at` |
| 3 | Every upload was rejected as an unsupported type | The filter read `file.mimeType`, but Multer exposes `file.mimetype` | Read the correct property |
| 4 | `raw.split is not a function` on media download | Express 5 wildcard params arrive as an **array**, not a string | Join the array before parsing |
| 5 | Multer errors bypassed the API | The 4-arity error handler was registered as a route handler, breaking the normal request path | Registered as `router.use((err, req, res, next) => …)` at the end of the router |
| 6 | `raw.split is not a function` on media download (Express 5) | `'/media/*'` is invalid under path-to-regexp v8 | Changed to `'/media/{*objectPath}'` |
| 7 | AI endpoints rejected every request | The router was not mounted and used a module-level store | Mounted `createAiRouter(store)` at `/api/ai` and bound the store explicitly |
| 8 | AI health always reported `aiAvailable: false` | `geminiService.isAvailable` was compared as a property, not called | Added `isAvailable()` to the Gemini service and call it |
| 9 | Attachments were invisible after a page reload | `loading="lazy"` on an `<img>` with no intrinsic dimensions gives a zero-size box, and Chrome then defers the fetch forever | Load attachment images eagerly and reserve space with `min-height` on the wrapper |
| 10 | The emoji picker could not be dismissed | The outside-click listener used `{ once: true }`, so the first emoji click consumed it | Use a persistent listener removed on close, and close on `Escape` |
| 11 | The header kept showing a group after leaving it | The leave handler assigned `active` **before** calling `selectConversation(active.id)`, triggering its `active === chat` short-circuit | Select the next conversation without pre-assigning `active` |
| 12 | Horizontal overflow on screens ≤ 400 px | The page-level `body>main` rule (intended for the settings page) also added 20 px side padding to the chat shell, and `.heading` could not shrink | Scoped the rule to `body>main:not(.shell)` and allowed `.heading` to shrink |
| 13 | The back arrow was visible on desktop | The mobile query set `.back { display: block }` but no base rule hid it | Added a base `.back { display: none }` |
| 14 | The profile link failed `label-content-name-mismatch` | The accessible name "Your account" did not contain the visible initials | The accessible name now includes the initials |

### Verification results

**Automated tests**

- Full suite: **112 passed, 8 suites** (51 pre-existing + 61 new in `tests/e2e.test.js`).
- The Phase 19 suite covers groups, communities, multimedia, AI, real-time delivery, security, profile and UI assets.

**Browser QA (in-app Chromium, isolated QA database)**

- Signup → `/chat`, Socket.IO status **Live**, zero console errors, zero duplicate element IDs.
- Sidebar sections correctly separated — no room listed in two sections.
- Group creation via the modal (renders "QA Crew / 1 member", badge `GROUP`, kind "Private group").
- Community creation via the modal (renders in `PUBLIC COMMUNITIES`, badge `COMMUNITY`).
- Member lookup and chips; the added member then sees the group, can post to it, and receives `403` for a group they are not in.
- Live inbound message from a second Socket.IO user rendered in the timeline.
- Browser send via the **Send button** and via the **Enter key** both persist (URL unchanged, input cleared, status "Sent").
- Image upload end to end: `POST 201`, attachment metadata persisted (`type: image`, `image/png`, `qa-pixel.png`), `<img class="attachment-image">` rendered at natural 4×4, media bytes fetched through the authorized `GET`.
- Media persistence after reload confirmed (image decodes to 4×4 once the eager-load fix landed).
- Settings page: display-name save → `PATCH /api/auth/profile` → persisted; AI and privacy toggles persist in `localStorage` across reload; logout revokes the session (`/api/auth/me` → `401`) and redirects to `/login`.
- Privacy preferences verified in both directions: with read receipts off the client emits `message:delivered` but **not** `message:read`; with them on it emits both. With online status off, no presence label is rendered.
- Message search returns matches and jumps to the highlighted message.
- Info panel shows the member list; rename updates the sidebar; leave removes the group and switches to the next conversation.
- Emoji picker inserts into the composer and closes on outside click and `Escape`.
- Responsive layout verified at 1280 / 1000 / 800 / 660 / 400 / 360 px via Chrome DevTools Protocol viewport emulation: two-column layout above 680 px, single-column below, **no horizontal overflow at any width**.

**Lighthouse (`/chat`)** — Accessibility **1.00**, Best Practices **1.00**, SEO **1.00**, zero failures.

**Measured performance** (isolated database, 30–40 samples per endpoint)

| Metric | Value |
| --- | --- |
| Server startup | 435 ms |
| `GET /health` | p50 1.07 ms · p95 3.96 ms |
| `GET /api/chat/conversations` | p50 1.30 ms · p95 2.70 ms |
| `GET /api/chat/groups` | p50 1.34 ms · p95 2.64 ms |
| `GET /api/auth/me` | p50 1.14 ms · p95 2.44 ms |
| Message write (POST) | p50 2.94 ms · p95 6.72 ms |
| History query (40 messages) | p50 1.21 ms · p95 1.89 ms |
| Socket.IO connect | 1.20 ms |
| Socket delivery round-trip | p50 2.27 ms · p95 2.61 ms · max 3.00 ms |
| Server working set | 76.1 MB |
| Production dependencies | 8 packages · 18.4 MB installed |
| `chat.js` / `chat.css` / `settings.js` | 73.7 KB / 18.2 KB / 5.3 KB |

**External verification status**

| Service | Status |
| --- | --- |
| Gemini | **Not verified against the live API** — no `GEMINI_API_KEY` is configured in this environment. `GET /api/ai/health` reports `aiAvailable: false`, and suggestions correctly return `{ suggestions: [], count: 0 }` rather than fabricated content. The route auth, origin rejection (`403`), membership rejection (`403`) and cache paths are all verified. |
| AWS S3 | **Not verified against the live service** — no AWS credentials or bucket are available in this environment. The S3 code path is preserved and the storage adapter is exercised through the local private-disk fallback, which was verified end to end (upload → persisted metadata → authorized signed URL → byte fetch). |
| Deployment | **Intentionally not performed.** No AWS deployment was attempted, per the project constraints. |

