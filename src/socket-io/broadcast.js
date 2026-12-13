'use strict';
const { requireSession, roomName } = require('./middleware');

/**
 * Build the `message.created` broadcaster. The REST route calls this only
 * after `store.createMessage()` has persisted the row. Members whose session
 * is no longer valid are disconnected instead of receiving the event.
 */
function createBroadcast(io, store) {
  return function broadcast(conversationId, message) {
    const room = roomName(conversationId);
    const members = io.sockets.adapter.rooms.get(room);
    if (members) {
      for (const id of members) {
        const socket = io.sockets.sockets.get(id);
        if (!socket) continue;
        if (!requireSession(socket, store)) socket.disconnect(true);
      }
    }
    io.to(room).emit('message.created', {
      type: 'message.created',
      conversationId,
      message
    });
  };
}

module.exports = { createBroadcast };
