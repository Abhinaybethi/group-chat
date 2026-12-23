'use strict';
const { Server } = require('socket.io');
const { createBroadcast } = require('./broadcast');
const { disconnectSession, disconnectUser, startSessionSweep } = require('./lifecycle');
const { registerChatHandlers } = require('./handlers/chat');
const { currentSession } = require('../auth/session');
const { allowRequest, userRoomName } = require('./middleware');

/**
 * Attach the single Socket.IO server to the existing HTTP server.
 *
 * Public interface is unchanged from `src/chat/live.js`:
 *   - returns `{ io, broadcast, disconnectSession, close }`
 *   - exposes `app.locals.broadcastMessage` and `app.locals.disconnectSession`
 *   - `close(cb)` stops the session sweep and closes the attached HTTP server
 */
function attachLive(server, app) {
  // Guarantee a single Socket.IO instance per app/server pair.
  if (app.locals.socketIO) return app.locals.socketIO;

  const store = app.locals.store;
  const io = new Server(server, { serveClient: true, allowRequest });
  io.use((socket, next) => {
    // Try to get the session using socket.request (original behavior)
    let session;
    if (socket.request && socket.request.headers) {
      session = currentSession(socket.request, store);
    }
    // Fall back to socket.auth token (set when connecting with auth option)
    if (!session && socket.auth && socket.auth.token) {
      // Pass the full auth token string to currentSession
      session = currentSession(socket.auth.token, store);
    }
    // Fall back to reading cookie from handshake
    if (!session) {
      let cookie = '';
      if (socket.handshake && socket.handshake.headers?.cookie) {
        cookie = socket.handshake.headers.cookie;
      }
      if (cookie) {
        const mockReq = { headers: { cookie } };
        session = currentSession(mockReq, store);
      }
    }
    if (!session) {
      const error = new Error('Unauthenticated');
      error.data = { code: 'UNAUTHENTICATED' };
      return next(error);
    }
    socket.data.user = session.user;
    socket.data.userId = session.user.id;
    socket.data.tokenHash = session.tokenHash;
    next();
  });

  const broadcast = createBroadcast(io, store);

  /**
   * Send a targeted event to a set of users through their personal rooms.
   *
   * Used for events that concern one person rather than a conversation, for
   * example "you were added to a group". The personal room is joined by every
   * authenticated connection, so the event arrives even when the user has no
   * conversation open.
   */
  const notifyUsers = (userIds, eventName, payload) => {
    const ids = Array.isArray(userIds) ? userIds : [userIds];
    for (const userId of ids) {
      if (typeof userId !== 'string' || !userId) continue;
      io.to(userRoomName(userId)).emit(eventName, payload);
    }
  };

  // Phase 13: helper object passed to chat handlers for room-key validation.
  const middleware = {
    generateRoomId: require('./utils/roomId').generateRoomId
  };

  io.on('connection', (socket) => registerChatHandlers(socket, store, broadcast, middleware));

  const stopSessionSweep = startSessionSweep(io, store);
  const disconnect = (tokenHash) => disconnectSession(io, tokenHash);
  const disconnectSocketsForUser = (userId) => disconnectUser(io, userId);

  app.locals.broadcastMessage = broadcast;
  app.locals.disconnectSession = disconnect;
  app.locals.disconnectUser = disconnectSocketsForUser;
  app.locals.notifyUsers = notifyUsers;

  let closed = false;
  const handle = {
    io,
    broadcast,
    notifyUsers,
    disconnectSession: disconnect,
    disconnectUser: disconnectSocketsForUser,
    close(callback) {
      stopSessionSweep();
      delete app.locals.broadcastMessage;
      delete app.locals.disconnectSession;
      delete app.locals.disconnectUser;
      delete app.locals.notifyUsers;
      delete app.locals.socketIO;
      if (closed) {
        if (callback) callback();
        return Promise.resolve();
      }
      closed = true;
      // io.close also closes the underlying HTTP server it is attached to.
      return io.close(callback);
    }
  };

  app.locals.socketIO = handle;
  return handle;
}

module.exports = { attachLive };
