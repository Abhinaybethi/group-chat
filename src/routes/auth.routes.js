'use strict';
const express = require('express');
const { validateSignup, validateLogin } = require('../../public/js/validation');
const { hashPassword, verifyPassword } = require('../auth/password');
const { startSession, currentSession, endSession } = require('../auth/session');

function createAuthRouter(store) {
  const router = express.Router();
  const failures = new Map();
  const LIMIT = 10, WINDOW_MS = 15 * 60 * 1000;
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (req.headers['sec-fetch-site'] === 'cross-site') {
        return res.status(403).json({ ok: false, code: 'ORIGIN_REJECTED' });
      }
      if (req.headers.origin) {
        try {
          const origin = new URL(req.headers.origin);
          const expected = new URL(req.protocol + '://' + req.get('host'));
          if (origin.origin !== expected.origin) return res.status(403).json({ ok: false, code: 'ORIGIN_REJECTED' });
        } catch {
          return res.status(403).json({ ok: false, code: 'ORIGIN_REJECTED' });
        }
      }
    }
    next();
  });

  router.post('/signup', async (req, res) => {
    const body = req.body || {};
    const result = validateSignup(body);
    if (!result.valid) return res.status(422).json({
      ok: false, code: 'VALIDATION_ERROR',
      message: 'Please correct the highlighted fields.', errors: result.errors
    });
    const { fullName, email, phone, country } = result.values;
    const errors = {};
    if (store.findUser('email', email)) errors.email = 'This email is already registered.';
    if (store.findUser('phone', phone)) errors.phone = 'This phone number is already registered.';
    if (Object.keys(errors).length) return res.status(409).json({
      ok: false, code: 'ACCOUNT_EXISTS', message: 'An account already uses these details.', errors
    });
    const passwordHash = await hashPassword(body.password);
    let user;
    try {
      user = store.createUser({ fullName, email, phone, country, passwordHash });
    } catch (error) {
      if (String(error.code || '').includes('SQLITE_CONSTRAINT')) return res.status(409).json({
        ok: false, code: 'ACCOUNT_EXISTS', message: 'An account already uses this email or phone.', errors: {}
      });
      throw error;
    }
    startSession(req, res, store, user.id);
    return res.status(201).json({ ok: true, code: 'ACCOUNT_CREATED', authenticated: true, message: 'Your account has been created.', user });
  });

  router.post('/login', async (req, res) => {
    const body = req.body || {};
    const result = validateLogin(body);
    if (!result.valid) return res.status(422).json({
      ok: false, code: 'VALIDATION_ERROR',
      message: 'Please correct the highlighted fields.', errors: result.errors
    });
    const key = req.ip + ':' + result.values.identifier;
    const now = Date.now();
    if (failures.size > 10000) failures.clear();
    let record = failures.get(key);
    if (record && now >= record.until) { failures.delete(key); record = null; }
    if (record && record.count >= LIMIT) {
      res.setHeader('Retry-After', String(Math.ceil((record.until - now) / 1000)));
      return res.status(429).json({ ok: false, code: 'RATE_LIMITED', message: 'Too many attempts. Please try again later.' });
    }
    const user = store.findUser(result.values.identifierType, result.values.identifier);
    // Uniformly perform a scrypt operation for unknown and known accounts.
    const dummyHash = 'scrypt$16384$e9dd73b50bb104627086dc9ebc9aca10$' +
      'b3765ed0b4ade0177d03015b581ea1c581f7712d98360481cb34071759a2d615d57' +
      'cfdf83032d13608ec08fac4554b7f4ec52bd1705b4c3779e026b70ab5b77df';
    const validPassword = await verifyPassword(body.password, user ? user.password_hash : dummyHash);
    if (!user || !validPassword) {
      failures.set(key, { count: record ? record.count + 1 : 1, until: record ? record.until : now + WINDOW_MS });
      return res.status(401).json({ ok: false, code: 'INVALID_CREDENTIALS', message: 'Incorrect email/phone or password.' });
    }
    failures.delete(key);
    startSession(req, res, store, user.id);
    return res.status(200).json({
      ok: true, code: 'LOGIN_SUCCESS', authenticated: true, message: 'You are signed in.',
      user: { id: user.id, fullName: user.full_name, email: user.email, phone: user.phone, country: user.country }
    });
  });

  router.get('/api/auth/me', (req, res) => {
    const session = currentSession(req, store);
    if (!session) return res.status(401).json({ ok: false, code: 'UNAUTHENTICATED' });
    return res.status(200).json({ ok: true, authenticated: true, user: session.user });
  });

  // PATCH /api/auth/profile - Update the signed-in user's display name.
  router.patch('/api/auth/profile', (req, res) => {
    const session = currentSession(req, store);
    if (!session) return res.status(401).json({ ok: false, code: 'UNAUTHENTICATED' });
    if (!req.is('application/json')) return res.status(415).json({ ok: false, code: 'JSON_REQUIRED' });
    const fullName = typeof req.body?.fullName === 'string' ? req.body.fullName.trim() : '';
    if (!fullName || fullName.length > 80) {
      return res.status(422).json({ ok: false, code: 'INVALID_DISPLAY_NAME', message: 'Display name must be 1-80 characters.' });
    }
    const updated = store.updateDisplayName(session.user.id, fullName);
    if (!updated) return res.status(404).json({ ok: false, code: 'USER_NOT_FOUND' });
    return res.json({ ok: true, user: updated });
  });

  router.post('/api/auth/logout', (req, res) => {
    const tokenHash = endSession(req, res, store);
    // Drop any live socket that was authenticated with this revoked session.
    if (tokenHash) req.app.locals.disconnectSession?.(tokenHash);
    return res.status(200).json({ ok: true, code: 'LOGGED_OUT' });
  });
  return router;
}
module.exports = { createAuthRouter };
