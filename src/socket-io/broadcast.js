'use strict';
const { requireSession, roomName, userRoomName } = require('./middleware');

/**
 * Build the message broadcaster. The REST route or socket handler calls this
 * only after the message has been persisted. Members whose session is no
 * longer valid are disconnected instead of receiving the event.
 *
 * Delivery goes to the conversation room and, for direct conversations, also to
 * each member's personal notification room so inactive clients still receive
 * updates. Socket.IO dedupes per socket within one emit.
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

    const payload = { type: 'message.created', conversationId, message };
    const conversation = typeof store.getConversation === 'function' ? store.getConversation(conversationId) : null;
    let target = io.to(room);
    if (conversation && conversation.type === 'direct' && typeof store.listConversationMemberIds === 'function') {
      for (const userId of store.listConversationMemberIds(conversationId)) {
        target = target.to(userRoomName(userId));
      }
    }

    // Emit both names for compatibility: legacy clients listen to
    // `message.created`; Phase 12 clients listen to `new_message`.
    target.emit('message.created', payload);
    target.emit('new_message', payload);
  };
}

module.exports = { createBroadcast };
