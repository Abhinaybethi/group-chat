'use strict';
const { Server } = require('socket.io');
const { currentSession } = require('../auth/session');

/**
 * Attach a Socket.IO server to the existing HTTP server.
 *
 * Authentication reuses the HttpOnly `cove_session` cookie: the handshake
 * request is validated against SQLite before a socket is accepted. Each
 * authenticated socket joins a room per permitted conversation so messages
 * are only broadcast to members of that conversation.
 */
function attachLive(server, app) {
  const store = app.locals.store;
  const io = new Server(server, {
    // Serve /socket.io/socket.io.js from this same origin.
    serveClient: true,
    allowRequest(req, callback) {
      // Browsers always send Origin on a WebSocket handshake, so a cross-site
      // origin is rejected here. Requests without Origin (same-origin polling,
      // Node clients) still need a valid session cookie below.
      const origin = req.headers.origin;
      if (origin) {
        const expected = (req.socket.encrypted ? 'https' : 'http') + '://' + req.headers.host;
        if (origin !== expected) return callback('origin rejected', false);
      }
      callback(null, true);
    }
  });

  io.use((socket, next) => {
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
  });

  io.on('connection', (socket) => {
    // Signed-in users may access every public conversation.
    const conversations = store.listConversations();
    for (const conversation of conversations) socket.join(roomName(conversation.id));
    socket.emit('chat:ready', {
      ok: true,
      userId: socket.data.userId,
      conversations: conversations.map((conversation) => conversation.id)
    });

    socket.on('chat:join', (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!currentSession(socket.request, store)) {
        reply({ ok: false, code: 'UNAUTHENTICATED' });
        return socket.disconnect(true);
      }
      const conversationId = payload && typeof payload.conversationId === 'string' ? payload.conversationId : '';
      if (!store.hasConversation(conversationId)) {
        return reply({ ok: false, code: 'CHAT_NOT_FOUND' });
      }
      socket.join(roomName(conversationId));
      reply({ ok: true, conversationId });
    });

    socket.on('chat:ping', (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const session = currentSession(socket.request, store);
      if (!session) {
        reply({ ok: false, code: 'UNAUTHENTICATED' });
        return socket.disconnect(true);
      }
      reply({
        ok: true,
        pong: true,
        userId: session.user.id,
        echo: payload && typeof payload.nonce === 'string' ? payload.nonce : null,
        at: new Date().toISOString()
      });
    });
  });

  function roomName(conversationId) {
    return 'conversation:' + conversationId;
  }

  function broadcast(conversationId, message) {
    const room = roomName(conversationId);
    const members = io.sockets.adapter.rooms.get(room);
    if (members) {
      for (const id of members) {
        const socket = io.sockets.sockets.get(id);
        if (!socket) continue;
        if (!currentSession(socket.request, store)) socket.disconnect(true);
      }
    }
    io.to(room).emit('message.created', { type: 'message.created', conversationId, message });
  }

  function disconnectSession(tokenHash) {
    if (!tokenHash) return;
    for (const socket of io.sockets.sockets.values()) {
      if (socket.data.tokenHash === tokenHash) socket.disconnect(true);
    }
  }

  // Expired or revoked sessions must lose live access even without a logout.
  const timer = setInterval(() => {
    for (const socket of io.sockets.sockets.values()) {
      if (!currentSession(socket.request, store)) socket.disconnect(true);
    }
  }, 10000);
  timer.unref();

  app.locals.broadcastMessage = broadcast;
  app.locals.disconnectSession = disconnectSession;

  return {
    io,
    disconnectSession,
    broadcast,
    // io.close also closes the underlying HTTP server it is attached to.
    close(callback) {
      clearInterval(timer);
      delete app.locals.broadcastMessage;
      delete app.locals.disconnectSession;
      return io.close(callback);
    }
  };
}

module.exports = { attachLive };
