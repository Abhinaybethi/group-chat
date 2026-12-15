'use strict';
const { requireSession, roomName, userRoomName } = require('../middleware');

function ackOf(ack) {
  return typeof ack === 'function' ? ack : () => {};
}

function normalizeMessage(text) {
  return typeof text === 'string' ? text.trim() : '';
}

/**
 * Register chat events for one authenticated connection. REST remains the
 * primary write path, but `new_message` is also supported as a socket action
 * that uses the same store persistence + broadcast service.
 */
function registerChatHandlers(socket, store, broadcast) {
  // Personal notification channel (for inactive-conversation updates).
  socket.join(userRoomName(socket.data.userId));

  // Public rooms are joined automatically (existing behaviour). Direct rooms are
  // joined explicitly via join_room, but we also pre-join known memberships so
  // notifications are resilient after reconnect.
  const conversations = store.listConversations(socket.data.userId);
  for (const conversation of conversations) {
    if (conversation.type !== 'direct') socket.join(roomName(conversation.id));
  }

  socket.emit('chat:ready', {
    ok: true,
    userId: socket.data.userId,
    conversations: conversations.map((conversation) => conversation.id)
  });

  function handleJoin(payload, ack) {
    const reply = ackOf(ack);
    const session = requireSession(socket, store);
    if (!session) {
      reply({ ok: false, code: 'UNAUTHENTICATED' });
      return socket.disconnect(true);
    }
    const conversationId = payload && typeof payload.conversationId === 'string' ? payload.conversationId : '';
    if (!conversationId || !store.hasConversation(conversationId)) {
      return reply({ ok: false, code: 'CHAT_NOT_FOUND' });
    }
    if (!store.canAccessConversation(conversationId, session.user.id)) {
      return reply({ ok: false, code: 'FORBIDDEN' });
    }
    socket.join(roomName(conversationId));
    reply({ ok: true, conversationId });
  }

  function handleLeave(payload, ack) {
    const reply = ackOf(ack);
    const session = requireSession(socket, store);
    if (!session) {
      reply({ ok: false, code: 'UNAUTHENTICATED' });
      return socket.disconnect(true);
    }
    const conversationId = payload && typeof payload.conversationId === 'string' ? payload.conversationId : '';
    if (!conversationId || !store.hasConversation(conversationId)) {
      return reply({ ok: false, code: 'CHAT_NOT_FOUND' });
    }
    if (!store.canAccessConversation(conversationId, session.user.id)) {
      return reply({ ok: false, code: 'FORBIDDEN' });
    }
    // Leaving the active room only stops realtime delivery to this socket.
    socket.leave(roomName(conversationId));
    reply({ ok: true, conversationId });
  }

  // Backward-compatible event.
  socket.on('chat:join', handleJoin);
  // Assignment-required event name.
  socket.on('join_room', handleJoin);
  socket.on('leave_room', handleLeave);

  socket.on('chat:ping', (payload, ack) => {
    const reply = ackOf(ack);
    const session = requireSession(socket, store);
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

  socket.on('new_message', (payload, ack) => {
    const reply = ackOf(ack);
    const session = requireSession(socket, store);
    if (!session) {
      reply({ ok: false, code: 'UNAUTHENTICATED' });
      return socket.disconnect(true);
    }
    const conversationId = payload && typeof payload.conversationId === 'string' ? payload.conversationId : '';
    if (!conversationId || !store.hasConversation(conversationId)) {
      return reply({ ok: false, code: 'CHAT_NOT_FOUND' });
    }
    if (!store.canAccessConversation(conversationId, session.user.id)) {
      return reply({ ok: false, code: 'FORBIDDEN' });
    }
    const text = normalizeMessage(payload && payload.message);
    if (!text || text.length > 2000) {
      return reply({ ok: false, code: 'INVALID_MESSAGE' });
    }
    const clientMessageId = payload && typeof payload.clientMessageId === 'string' ? payload.clientMessageId : undefined;

    try {
      const message = store.createMessage(conversationId, session.user, text, clientMessageId);
      if (typeof broadcast === 'function') broadcast(conversationId, message);
      return reply({ ok: true, message, conversationId });
    } catch (error) {
      return reply({ ok: false, code: 'MESSAGE_FAILED' });
    }
  });
}

module.exports = { registerChatHandlers };
