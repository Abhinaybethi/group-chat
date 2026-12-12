# Cove — Group Chat App

A premium, WhatsApp-inspired group chat application. **Phase 1** delivers the responsive
signup and login experience: a polished split-screen interface, shared validation that runs
identically in the browser and on the server, and an Express backend that validates requests
without creating accounts yet.

> **Phase 1 scope** — This milestone is the authentication *frontend* and its validation
> contract. There is no database, no session, no password storage, and no real sign-in.
> Secure authentication arrives in Phase 2.

---

## Overview

Cove is designed as a calm, low-noise place for everyday group conversations. The Phase 1
interface is built around the WhatsApp visual language — deep charcoal surfaces, a single teal
accent, and quiet typography — while staying readable and fast on every screen size.

The UI is deliberately honest: a valid submission is validated, then clearly told that account
creation is not enabled yet. Nothing is faked, and no credentials are stored anywhere.

---

## Milestone

| Item | Status |
| --- | --- |
| Responsive signup page | ✅ Complete |
| Responsive login page | ✅ Complete |
| Shared client/server validation | ✅ Complete |
| Express server with `/signup`, `/login`, `/health` | ✅ Complete |
| Automated validation and route tests | ✅ 14 passing |
| Real-browser interaction and responsive checks | ✅ Complete |
| Account creation, sessions, password storage | ⏳ Phase 2 |

---

## Tech stack

- **Node.js** (>= 20) and **Express 5** — static asset hosting and JSON endpoints
- **HTML5, CSS3, vanilla JavaScript** — no framework, no build step, no third-party scripts
- **Jest 30** — unit and HTTP integration tests
- **Shared UMD validation module** — one implementation used by the browser, Express, and Jest

No paid services, no external fonts or CDNs, and no unnecessary dependencies. The production
dependency list is exactly one package (`express`).

---

## Project structure

```
group-chat-app/
├── public/
│   ├── css/
│   │   └── styles.css          # Design system, layout, responsive rules
│   ├── js/
│   │   ├── validation.js       # Shared UMD validation (browser + Node)
│   │   ├── form-utils.js       # Errors, status, submit state, toggles
│   │   ├── signup.js           # Signup controller
│   │   └── login.js            # Login controller
│   └── favicon.svg
├── src/
│   ├── app.js                  # Express app factory
│   ├── middleware/
│   │   ├── security.js         # CSP and hardening headers
│   │   └── errors.js           # 404, JSON, and error handling
│   └── routes/
│       ├── pages.routes.js     # GET /, /signup, /login
│       └── auth.routes.js      # POST /signup, POST /login
├── tests/
│   ├── validation.test.js      # Validation rules
│   └── server.test.js          # HTTP routes and security
├── views/
│   ├── signup.html
│   └── login.html
├── server.js                   # HTTP entry point
├── package.json
└── .editorconfig / .gitignore
```

---

## Install and run

Requirements: **Node.js 20 or newer**.

```bash
cd group-chat-app
npm install
npm start
```

Then open:

- Signup — <http://localhost:3000/signup>
- Login — <http://localhost:3000/login>
- Health — <http://localhost:3000/health>

Other scripts:

```bash
npm run dev        # Node watch mode
npm test           # Run the Jest suite
npm run test:watch # Jest in watch mode
```

The server binds to `127.0.0.1:3000` by default. Override with environment variables:

```bash
PORT=4000 HOST=0.0.0.0 npm start
```

---

## Features

### Signup

- Full name, email address, country selector (66 countries with dial codes), phone number, and password
- Inline, field-level errors that appear on blur and clear as soon as the value is corrected
- Country-aware phone placeholders and national-number length rules
- Accepts `+`, `00`, pasted international formats, and national trunk prefixes (for example, UK `07911…`)
- Password visibility toggle with correct `aria-pressed` and `aria-label` states
- Live password strength meter (score 0–4) with requirement checklist
- Inline "passwords are never stored or logged" reassurance

### Login

- A single **email or phone number** field with automatic type detection and a live badge
- Phone identifiers accept country codes and national formats
- Password visibility toggle and inline errors
- Clear link between login and signup

### Interaction and accessibility

- Duplicate submits are blocked while a request is in flight; the button shows a loading state
- Errors move focus to the first invalid field
- Keyboard-first: labelled controls, visible focus rings, skip link, logical tab order
- `prefers-reduced-motion` and `forced-colors` support
- Screen-reader-friendly status region and hints

### Responsive design

- Split-screen brand + form layout at 1024px and above
- On smaller screens the brand panel is hidden and the form is prioritized
- Country and phone fields stack below 380px
- 16px input text on mobile/tablet to prevent iOS zoom
- No horizontal overflow at 1440, 1280, 1024, 768, 390, 360, or 320px

### Security

- Shared validation prevents divergence between client and server
- Passwords are never written to `localStorage`, `sessionStorage`, cookies, logs, or the DOM after submit
- Strict CSP, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Permissions-Policy`
- JSON body limit and safe error responses that never leak stack traces or request bodies
- No password hashes or tokens are returned in Phase 1

### Validation rules

| Field | Rule |
| --- | --- |
| Full name | 2–60 characters; letters, spaces, apostrophes, hyphens |
| Email | Standard local/domain checks; requires a real TLD; max 254 characters |
| Phone | Country dial code + valid national length; India starts 6–9, US/Canada 2–9 |
| Password | 8–128 characters; at least one letter and one number; no spaces |

---

## API

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/` | Redirects to `/signup` |
| `GET` | `/signup` | Signup page |
| `GET` | `/login` | Login page |
| `GET` | `/health` | Service health and uptime |
| `POST` | `/signup` | Validate signup data |
| `POST` | `/login` | Validate login data |

Invalid payloads return `422` with a `VALIDATION_ERROR` code and per-field messages. Valid
payloads return `200` with an explicit Phase 1 contract:

```json
{
  "ok": true,
  "validated": true,
  "authenticated": false,
  "code": "AUTH_NOT_IMPLEMENTED",
  "phase": 2,
  "message": "Your details passed validation. Account creation is not enabled in Phase 1 — nothing was saved. Secure authentication will be connected in Phase 2."
}
```

The `authenticated: false` flag is intentional: a successful request means *validated*, not
*signed in*.

---

## Testing

```bash
npm test
```

The suite covers:

- Complete and valid signup data
- Missing required fields
- Invalid emails, phone numbers, and names
- Weak passwords and strength scoring
- Indian and international phone formats
- Login identifier detection for email and phone
- Public pages, redirects, and security headers
- Invalid and valid auth submissions
- 404 handling and malformed JSON

Current result: **2 suites, 14 tests, all passing.**

Manual verification was also performed in a real browser: empty-submit errors and focus,
error clearing, password toggle, strength transitions, duplicate-submit prevention, signup ↔
login navigation, country switching, zero browser-storage writes, zero console errors, and
responsive checks at seven viewport widths. Lighthouse reports **100** for accessibility,
best practices, and SEO on both pages.

---

## Limitations (Phase 1)

- **No accounts are created.** Signup validates the form and stops.
- **No login.** Credentials are validated, but authentication is intentionally not implemented.
- **No database, sessions, cookies, or JWT.** Nothing is persisted.
- **No password hashing or storage.** Passwords exist only in the request body for validation.
- **No chat features yet.** Groups, messages, and realtime transport are later phases.
- **English only**, and the country list is a practical subset of 66 countries.
- Phone rules are length/prefix based, not a full libphonenumber port.

---

## Roadmap

- **Phase 2 — Authentication:** database, password hashing (Argon2/bcrypt), sessions, rate limiting, email/phone verification
- **Phase 3 — Core chat:** groups, messages, realtime transport, presence
- **Phase 4 — Media and notifications:** attachments, push, search
- **Phase 5 — Production hardening:** observability, CI/CD, accessibility and load testing

---

## License

Private project. All rights reserved.
