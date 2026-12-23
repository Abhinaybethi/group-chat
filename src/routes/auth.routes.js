'use strict';
const express = require('express');
const { validateSignup, validateLogin } = require('../../public/js/validation');
const { hashPassword, verifyPassword } = require('../auth/password');
const { startSession, currentSession, endSession } = require('../auth/session');
const { requestPasswordReset, validateResetToken, resetPassword, resetEnabled, isValidEmail, normalizeEmail } = require('../services/passwordReset.service');

function createAuthRouter(store) {
  const router = express.Router();
  const failures = new Map();
  const LIMIT = 10, WINDOW_MS = 15 * 60 * 1000;
  const forgotIp = new Map();
  const forgotAccount = new Map();
  const FORGOT_IP_LIMIT = 10;
  const FORGOT_ACCOUNT_LIMIT = 3;
  const FORGOT_WINDOW_MS = 15 * 60 * 1000;

  function take(map, key, limit, windowMs) {
    const now = Date.now();
    if (map.size > 10000) map.clear();
    let record = map.get(key);
    if (record && now >= record.until) { map.delete(key); record = null; }
    if (record && record.count >= limit) return { ok: false, retryAfter: Math.ceil((record.until - now) / 1000) };
    map.set(key, { count: record ? record.count + 1 : 1, until: record ? record.until : now + windowMs });
    return { ok: true };
  }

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

  // POST /api/auth/forgot-password — generic response to prevent enumeration.
  router.post('/api/auth/forgot-password', async (req, res) => {
    const generic = { ok: true, message: 'If an account exists with this email, a password reset link will be sent.' };
    if (!resetEnabled()) {
      // Graceful: do not break UI; do not enumerate.
      return res.status(200).json({ ok: false, code: 'RESET_DISABLED', message: 'Password reset is not available right now. Please try again later.' });
    }
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    // Validate format; invalid format returns generic too? Better return 422 for obvious format errors (no enumeration, just bad input).
    if (!isValidEmail(email)) {
      return res.status(422).json({ ok: false, code: 'INVALID_EMAIL', message: 'Please enter a valid email address.', errors: { email: 'Please enter a valid email address.' } });
    }

    const ipLimit = take(forgotIp, req.ip || 'unknown', FORGOT_IP_LIMIT, FORGOT_WINDOW_MS);
    if (!ipLimit.ok) {
      res.setHeader('Retry-After', String(ipLimit.retryAfter));
      return res.status(429).json({ ok: false, code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.' });
    }
    const acctLimit = take(forgotAccount, email, FORGOT_ACCOUNT_LIMIT, FORGOT_WINDOW_MS);
    if (!acctLimit.ok) {
      // Generic response to avoid account-specific signal.
      return res.status(200).json(generic);
    }

    // Always perform a lookup + hash-timing equivalent path.
    const user = store.findUser('email', email);
    if (!user) {
      // Spend similar time as a real request by doing no email send but still returning generic.
      await new Promise((r) => setTimeout(r, 150));
      return res.status(200).json(generic);
    }

    try {
      await requestPasswordReset(store, email);
    } catch (err) {
      console.error('[password-reset] request failed');
      // Still generic; no provider/user details.
    }
    return res.status(200).json(generic);
  });

  // POST /api/auth/reset-password — validates token and sets a new password.
  router.post('/api/auth/reset-password', async (req, res) => {
    const body = req.body || {};
    const token = typeof body.token === 'string' ? body.token : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const confirmPassword = typeof body.confirmPassword === 'string' ? body.confirmPassword : '';

    if (!token || token.length < 20 || token.length > 300) {
      return res.status(400).json({ ok: false, code: 'INVALID_TOKEN', message: 'This password reset link is invalid or has expired.' });
    }
    const { validatePassword } = require('../../public/js/validation');
    const pwCheck = validatePassword(password);
    if (!pwCheck.valid) {
      return res.status(422).json({ ok: false, code: 'VALIDATION_ERROR', message: pwCheck.message, errors: { password: pwCheck.message } });
    }
    if (password !== confirmPassword) {
      return res.status(422).json({ ok: false, code: 'VALIDATION_ERROR', message: 'Passwords do not match.', errors: { confirmPassword: 'Passwords do not match.' } });
    }

    const checked = validateResetToken(store, token);
    if (!checked.ok) {
      const msg = checked.code === 'TOKEN_EXPIRED'
        ? 'This password reset link has expired. Please request a new one.'
        : 'This password reset link is invalid or has already been used.';
      return res.status(400).json({ ok: false, code: checked.code, message: msg });
    }

    const result = await resetPassword(store, token, password, { hashPassword });
    if (!result.ok) {
      const msg = result.code === 'TOKEN_EXPIRED'
        ? 'This password reset link has expired. Please request a new one.'
        : 'This password reset link is invalid or has already been used.';
      return res.status(400).json({ ok: false, code: result.code, message: msg });
    }

    // Disconnect any live sockets for this user (DB sessions already revoked).
    try { req.app.locals.disconnectUser?.(result.userId); } catch {}
    return res.status(200).json({ ok: true, message: 'Your password has been reset. Please log in with your new password.' });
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
