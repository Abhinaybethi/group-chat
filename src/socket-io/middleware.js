'use strict';
const { currentSession } = require('../auth/session');
const { generateRoomId } = require('./utils/roomId');

/**
 * Engine.IO handshake gate. Browsers always send Origin on a WebSocket
 * handshake, so a cross-site origin is rejected here. Requests without an
 * Origin header (same-origin polling, Node clients) still need a valid
 * session cookie in `authenticate()`.
 */
function allowRequest(req, callback) {
  const origin = req.headers.origin;
  if (origin) {
    const expected = (req.socket.encrypted ? 'https' : 'http') + '://' + req.headers.host;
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
 *
 * This is a re-export of the utility from `src/socket-io/utils/roomId`.
 * It is provided here for convenience so that handlers can require it from
 * the middleware module without an extra import.
 */
module.exports.generateRoomId = generateRoomId;

module.exports = { allowRequest, authenticate, requireSession, roomName, userRoomName };
