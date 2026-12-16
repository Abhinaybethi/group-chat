'use strict';
const crypto = require('node:crypto');
const COOKIE_NAME = 'cove_session';
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;

function fingerprint(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}
function cookieOptions() {
  return {
    httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production',
    path: '/', maxAge: SESSION_MS
  };
}
function startSession(req, res, store, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  store.cleanExpiredSessions();
  store.saveSession(fingerprint(token), userId, Date.now() + SESSION_MS);
  res.cookie(COOKIE_NAME, token, cookieOptions());
}
function readSessionToken(req) {
  // Accept a request object with headers.cookie (original behavior)
  if (req && req.headers) {
    const header = req.headers.cookie || '';
    const match = header.split(';').map((entry) => entry.trim()).find((entry) => entry.startsWith(COOKIE_NAME + '='));
    if (!match) return null;
    const token = match.slice(COOKIE_NAME.length + 1);
    return /^[0-9a-f]{64}$/.test(token) ? token : null;
  }
  // Also accept a cookie string directly: 'cove_session=...'
  if (typeof req === 'string') {
    const match = req.match(/^cove_session=([0-9a-f]{64})$/);
    if (match) {
      return match[1];
    }
    return null;
  }
  return null;
}
function currentSession(req, store) {
  const token = readSessionToken(req);
  if (!token) return null;
  const tokenHash = fingerprint(token);
  const user = store.getSession(tokenHash);
  return user ? { user, tokenHash } : null;
}
function endSession(req, res, store) {
  const token = readSessionToken(req);
  const tokenHash = token ? fingerprint(token) : null;
  if (tokenHash) store.revokeSession(tokenHash);
  const options = cookieOptions();
  delete options.maxAge;
  res.clearCookie(COOKIE_NAME, options);
  return tokenHash;
}
module.exports = { startSession, currentSession, endSession, COOKIE_NAME };
