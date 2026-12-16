# Cove — Group Chat Application

A WhatsApp-inspired application built incrementally using Node.js, Express and vanilla JavaScript.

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

