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
