'use strict';
const { requireSession, roomName } = require('../middleware');

/**
 * Register the chat events for one authenticated connection. This module
 * never persists messages: REST remains the single write path.
 */
function registerChatHandlers(socket, store) {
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
    if (!requireSession(socket, store)) {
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
}

module.exports = { registerChatHandlers };
