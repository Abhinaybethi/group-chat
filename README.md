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

Authenticated chat dashboard, conversations and message persistence; then groups and Socket.IO.

## Phase 3: chat view

Open `/chat` after signing in. Includes searchable demo conversations, local message composer, timestamps, responsive navigation and scroll controls. Messages are in-memory previews only and reset on reload; no delivery or messaging API exists yet.

## Phase 4: persistent messages

Authenticated users share three public rooms. GET /api/chat/conversations lists rooms; GET and POST /api/chat/conversations/:id/messages read all messages and save a JSON `{message}` respectively. Sender and timestamp are server controlled. Refresh to see other users' messages. No private rooms, real-time delivery, pagination or idempotency yet. Existing database tables are preserved.

## Phase 5: full message history

GET /api/chat/conversations/:id/messages returns all stored messages in chronological order, including id, userId, text, at and sender. The chat page fetches history on load and room selection. No polling yet. Full history is intentionally unbounded for this assignment; production should use cursor pagination.

## Phase 6: WebSockets

The same HTTP server exposes /ws/chat. Authenticated same-origin clients receive message.created events after REST persistence. All three rooms are public to signed-in users. Clients deduplicate by message ID and reload history on reconnect. No polling or private rooms; single-process broadcast only. Use HTTPS/WSS for deployment.
