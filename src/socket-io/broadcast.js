'use strict';
const { requireSession, roomName, userRoomName } = require('./middleware');

/**
 * A message payload is the persisted message record. Presence and typing
 * notifications are transient events and must never be mistaken for messages.
 */
function isMessagePayload(value) {
  return Boolean(value) && typeof value === 'object'
    && typeof value.id === 'string' && value.id.length > 0
    && typeof value.at === 'string';
}

/**
 * Build the message broadcaster. The REST route or socket handler calls this
 * only after the message has been persisted. Members whose session is no
 * longer valid are disconnected instead of receiving the event.
 *
 * Delivery goes to the conversation room and, for direct conversations, also to
 * each member's personal notification room so inactive clients still receive
 * updates. Socket.IO dedupes per socket within one emit.
 *
 * Presence and typing notifications are emitted under their own event names
 * with a flat payload, so a client can never insert them into the timeline.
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

    const conversation = typeof store.getConversation === 'function' ? store.getConversation(conversationId) : null;
    let target = io.to(room);
    if (conversation && conversation.type === 'direct' && typeof store.listConversationMemberIds === 'function') {
      for (const userId of store.listConversationMemberIds(conversationId)) {
        target = target.to(userRoomName(userId));
      }
    }

    // Transient notifications (presence, typing) use their own event names.
    if (!isMessagePayload(message)) {
      const event = message && typeof message === 'object' ? message : {};
      let eventName = 'chat:event';
      if (event.type === 'presence') eventName = 'presence:update';
      else if (event.type === 'typing') {
        eventName = event.status === 'stopped' ? 'typing:stopped' : 'typing:started';
      } else if (event.type === 'receipt') {
        // Delivery / read receipts let the sender see the state live.
        eventName = 'message:receipt';
      }
      target.emit(eventName, { ...event, conversationId });
      return;
    }

    const payload = { type: 'message.created', conversationId, message };

    // Emit both names for compatibility: legacy clients listen to
    // `message.created`; Phase 12 clients listen to `new_message`.
    target.emit('message.created', payload);
    target.emit('new_message', payload);
  };
}

module.exports = { createBroadcast };
