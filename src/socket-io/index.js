'use strict';
const { Server } = require('socket.io');
const { allowRequest, authenticate } = require('./middleware');
const { createBroadcast } = require('./broadcast');
const { disconnectSession, startSessionSweep } = require('./lifecycle');
const { registerChatHandlers } = require('./handlers/chat');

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

  const broadcast = createBroadcast(io, store);

  io.use(authenticate(store));
  io.on('connection', (socket) => registerChatHandlers(socket, store, broadcast));
  const stopSessionSweep = startSessionSweep(io, store);
  const disconnect = (tokenHash) => disconnectSession(io, tokenHash);

  app.locals.broadcastMessage = broadcast;
  app.locals.disconnectSession = disconnect;

  let closed = false;
  const handle = {
    io,
    broadcast,
    disconnectSession: disconnect,
    close(callback) {
      stopSessionSweep();
      delete app.locals.broadcastMessage;
      delete app.locals.disconnectSession;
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
