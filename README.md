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
