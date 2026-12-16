'use strict';
const express = require('express');
const { currentSession } = require('../auth/session');
const { validateEmail, normalizeEmail } = require('../../public/js/validation');

function createChatRouter(store) {
  const router = express.Router();
  const lookups = new Map();
  const LOOKUP_LIMIT = 20;
  const LOOKUP_WINDOW_MS = 60 * 1000;

  function rateLimitLookup(userId) {
    const now = Date.now();
    if (lookups.size > 5000) lookups.clear();
    let record = lookups.get(userId);
    if (record && now >= record.until) { lookups.delete(userId); record = null; }
    if (record && record.count >= LOOKUP_LIMIT) return false;
    lookups.set(userId, { count: record ? record.count + 1 : 1, until: record ? record.until : now + LOOKUP_WINDOW_MS });
    return true;
  }

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = currentSession(req, store);
    if (!session) return res.status(401).json({ ok: false, code: 'UNAUTHENTICATED' });
    req.chatUser = session.user;
    if (req.method === 'POST') {
      if (!req.is('application/json')) return res.status(415).json({ ok: false, code: 'JSON_REQUIRED' });
      if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== req.protocol + '://' + req.get('host'))) return res.status(403).json({ ok: false, code: 'ORIGIN_REJECTED' });
    }
    next();
  });

  router.get('/conversations', (req, res) => res.json({ ok: true, conversations: store.listConversations(req.chatUser.id) }));

  router.get('/groups', (req, res) => res.json({ ok: true, groups: store.listGroups(req.chatUser.id) }));

  router.get('/users', (req, res) => {
    if (!rateLimitLookup(req.chatUser.id)) return res.status(429).json({ ok: false, code: 'RATE_LIMITED' });
    const emailResult = validateEmail(req.query.email);
    if (!emailResult.valid) return res.status(422).json({ ok: false, code: 'INVALID_EMAIL', errors: { email: emailResult.message } });
    const email = normalizeEmail(req.query.email);
    if (email === req.chatUser.email) return res.status(400).json({ ok: false, code: 'SELF_CONVERSATION' });
    const user = store.findUser('email', email);
    if (!user) return res.status(404).json({ ok: false, code: 'USER_NOT_FOUND' });
    return res.json({ ok: true, user: { id: user.id, fullName: user.full_name, email: user.email } });
  });

  router.post('/conversations/direct', (req, res) => {
    if (!rateLimitLookup(req.chatUser.id)) return res.status(429).json({ ok: false, code: 'RATE_LIMITED' });
    const emailResult = validateEmail(req.body && req.body.email);
    if (!emailResult.valid) return res.status(422).json({ ok: false, code: 'INVALID_EMAIL', errors: { email: emailResult.message } });
    const email = normalizeEmail(req.body && req.body.email);
    if (email === req.chatUser.email) return res.status(400).json({ ok: false, code: 'SELF_CONVERSATION' });
    const other = store.findUser('email', email);
    if (!other) return res.status(404).json({ ok: false, code: 'USER_NOT_FOUND' });
    const conversation = store.createOrGetDirectConversation(req.chatUser.id, other.id);
    if (!conversation) return res.status(400).json({ ok: false, code: 'INVALID_CONVERSATION' });
    return res.status(200).json({ ok: true, conversation });
  });

  router.post('/conversations/group', (req, res) => {
    if (!rateLimitLookup(req.chatUser.id)) return res.status(429).json({ ok: false, code: 'RATE_LIMITED' });
    const groupName = typeof req.body?.groupName === 'string' ? req.body.groupName.trim() : '';
    if (!groupName) return res.status(422).json({ ok: false, code: 'INVALID_GROUP_NAME' });
    if (groupName === req.chatUser.fullName) return res.status(400).json({ ok: false, code: 'SELF_GROUP' });
    // create group with creator as first member
    const group = store.createGroupConversation(groupName, req.chatUser.id, []);
    if (!group) return res.status(400).json({ ok: false, code: 'INVALID_CONVERSATION' });
    // add creator as member (will be added by store function, but let's ensure)
    return res.status(201).json({ ok: true, group });
  });

  router.use('/conversations/:id/messages', (req, res, next) => {
    if (!store.canAccessConversation(req.params.id, req.chatUser.id)) {
      const exists = store.hasConversation(req.params.id);
      return res.status(exists ? 403 : 404).json({ ok: false, code: exists ? 'FORBIDDEN' : 'CHAT_NOT_FOUND' });
    }
    next();
  });

  router.get('/conversations/:id/messages', (req, res) => res.json({ ok: true, messages: store.listMessages(req.params.id) }));

  router.post('/conversations/:id/messages', (req, res) => {
    const text = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
    if (!text || text.length > 2000) return res.status(422).json({ ok: false, code: 'INVALID_MESSAGE' });
    const message = store.createMessage(req.params.id, req.chatUser, text, req.body && req.body.clientMessageId);
    req.app.locals.broadcastMessage?.(req.params.id, message);
    return res.status(201).json({ ok: true, message });
  });

  router.get('/groups/:id', (req, res) => {
    const group = store.getGroup(req.params.id);
    if (!group) return res.status(404).json({ ok: false, code: 'CHAT_NOT_FOUND' });
    if (!store.canAccessConversation(req.params.id, req.chatUser.id)) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN' });
    }
    return res.json({ ok: true, group });
  });

  router.post('/groups/:id/members', (req, res) => {
    const { add, remove } = req.body || {};
    if (add && Array.isArray(add)) {
      const result = store.addMembersToGroup(req.params.id, add, req.chatUser.id);
      return res.json({ ok: result });
    }
    if (remove && Array.isArray(remove)) {
      const result = store.removeMemberFromGroup(req.params.id, remove[0], req.chatUser.id);
      return res.json({ ok: result });
    }
    return res.status(400).json({ ok: false, code: 'MISSING_PARAMS' });
  });

  return router;
}
module.exports = { createChatRouter };
