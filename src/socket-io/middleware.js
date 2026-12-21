'use strict';
const { currentSession } = require('../auth/session');
const { generateRoomId } = require('./utils/roomId');

function isLoopback(addr) {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

function forwardedProto(req) {
  const header = req.headers['x-forwarded-proto'];
  if (!header) return null;
  // Only take the first value; reject anything unexpected.
  const proto = String(header).split(',')[0].trim().toLowerCase();
  return proto === 'https' || proto === 'http' ? proto : null;
}

/**
 * Engine.IO handshake gate. Browsers always send Origin on a WebSocket
 * handshake, so a cross-site origin is rejected here. Requests without an
 * Origin header (same-origin polling, Node clients) still need a valid
 * session cookie in `authenticate()`.
 *
 * Behind a trusted loopback reverse proxy (Nginx), use X-Forwarded-Proto/Host
 * only when the direct peer is loopback and TRUST_PROXY is enabled.
 */
function allowRequest(req, callback) {
  const origin = req.headers.origin;
  if (origin) {
    const trustProxy = process.env.TRUST_PROXY;
    const proxyTrusted = (trustProxy === 'loopback' || trustProxy === 'true' || trustProxy === '1' || (typeof trustProxy === 'string' && trustProxy && trustProxy !== 'false' && trustProxy !== '0'));
    const peer = req.socket && req.socket.remoteAddress;
    const viaTrustedProxy = proxyTrusted && isLoopback(peer);

    const proto = viaTrustedProxy ? (forwardedProto(req) || (req.socket.encrypted ? 'https' : 'http')) : (req.socket.encrypted ? 'https' : 'http');
    const host = req.headers.host;
    const expected = proto + '://' + host;
    if (origin !== expected) return callback('origin rejected', false);
  }
  callback(null, true);
}

/**
 * Namespace middleware. Identity comes exclusively from the HttpOnly session
 * cookie validated against SQLite; client-provided values are never trusted.
 */
function authenticate(store) {
  return function authenticateSocket(socket, next) {
    const session = currentSession(socket.request, store);
    if (!session) {
      const error = new Error('Unauthenticated');
      error.data = { code: 'UNAUTHENTICATED' };
      return next(error);
    }
    socket.data.user = session.user;
    socket.data.userId = session.user.id;
    socket.data.tokenHash = session.tokenHash;
    next();
  };
}

/**
 * Re-check the session for an already-connected socket. Used by event
 * handlers and by the broadcast/lifecycle paths so revoked or expired
 * sessions lose access immediately.
 */
function requireSession(socket, store) {
  return currentSession(socket.request, store);
}

function roomName(conversationId) {
  return 'conversation:' + conversationId;
}

function userRoomName(userId) {
  return 'user:' + userId;
}

/**
 * Generate a canonical deterministic room key for a direct (one-to-one)
 * conversation. Uses stable database user IDs; rejects self-conversations.
 * A-to-B and B-to-A produce identical keys.
 */
module.exports.generateRoomId = generateRoomId;

module.exports = { allowRequest, authenticate, requireSession, roomName, userRoomName };
