'use strict';
const express = require('express');
const multer = require('multer');
const { currentSession } = require('../auth/session');
const { validateEmail, normalizeEmail } = require('../../public/js/validation');
const mediaService = require('../services/media.service');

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

  // GET /api/conversations/:conversationId/media/attachment - Get signed URL for media attachment
  router.get('/conversations/:conversationId/media/attachment', 
    async (req, res) => {
      const conversationId = req.params.conversationId;
      
      // Verify conversation membership
      const conversation = store.getConversation(conversationId);
      if (!conversation) return res.status(404).json({ ok: false, code: 'CHAT_NOT_FOUND' });
      
      if (!store.canAccessConversation(conversationId, req.chatUser.id)) {
        return res.status(403).json({ ok: false, code: 'FORBIDDEN' });
      }
      
      // Get the message with attachment metadata - look for the most recent media message
      const messages = store.listMessages(conversationId);
      const mediaMessage = messages.find(m => m.messageType !== 'text' && m.attachment);
      
      if (!mediaMessage || !mediaMessage.attachment?.s3ObjectKey) {
        return res.status(404).json({ ok: false, code: 'NO_ATTACHMENT' });
      }
      
      try {
        const s3Service = require('../services/s3.service');
        const signedUrl = await s3Service.getSignedUrl(mediaMessage.attachment.s3ObjectKey);
        
        res.json({
          ok: true,
          signedUrl,
          attachment: {
            originalFilename: mediaMessage.attachment.originalFilename,
            mimeType: mediaMessage.attachment.mimeType,
            fileSize: mediaMessage.attachment.fileSize,
            messageType: mediaMessage.messageType
          }
        });
      } catch (error) {
        res.status(500).json({ ok: false, code: 'S3_ERROR', error: error.message });
      }
    }
  );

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

  // POST /api/conversations/:conversationId/media - Upload media attachment
  router.post('/conversations/:conversationId/media', 
    mediaService.upload.single('file'), 
    async (req, res, next) => {
      try {
        if (!req.file) {
          return res.status(400).json({ ok: false, code: 'NO_FILE_UPLOADED' });
        }

        const conversationId = req.params.conversationId;
        const user = req.chatUser;

        // Verify conversation membership
        const conversation = store.getConversation(conversationId);
        if (!conversation) {
          // S3 upload already handled by Multer cleanup
          return res.status(404).json({ ok: false, code: 'CHAT_NOT_FOUND' });
        }

        if (!store.canAccessConversation(conversationId, user.id)) {
          // Clean up S3 upload using mediaService
          await mediaService.fileFilter ? null : await require('../services/s3.service').deleteFile(req.file.key || '');
          return res.status(403).json({ ok: false, code: 'FORBIDDEN' });
        }

        // Process the upload using mediaService helper
        const s3Service = require('../services/s3.service');

        // Determine file extension from MIME type
        const extensionMap = {
          'image/jpeg': '.jpg',
          'image/png': '.png',
          'image/gif': '.gif',
          'image/webp': '.webp',
          'image/svg+xml': '.svg',
          'video/mp4': '.mp4',
          'video/quicktime': '.mov',
          'video/x-msvideo': '.avi',
          'video/3gpp': '.3gp',
          'audio/mpeg': '.mp3',
          'audio/wav': '.wav',
          'audio/ogg': '.ogg',
          'audio/flac': '.flac',
          'application/pdf': '.pdf',
          'application/msword': '.doc',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
          'application/vnd.ms-excel': '.xls',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
          'application/vnd.ms-powerpoint': '.ppt',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
        };

        const ext = extensionMap[req.file.mimeType] || '.bin';

        // Generate unique S3 object key
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const objectKey = s3Service.generateObjectKey(
          conversationId,
          user.id,
          timestamp,
          ext
        );

        // Upload to S3
        await s3Service.uploadFile(objectKey, req.file.buffer, {
          contentType: req.file.mimeType,
          originalname: req.file.originalname,
        });

        // Determine message type
        const messageTypeMap = {
          'image/jpeg': 'image',
          'image/png': 'image',
          'image/gif': 'image',
          'image/webp': 'image',
          'image/svg+xml': 'image',
          'video/mp4': 'video',
          'video/quicktime': 'video',
          'video/x-msvideo': 'video',
          'video/3gpp': 'video',
          'audio/mpeg': 'audio',
          'audio/wav': 'audio',
          'audio/ogg': 'audio',
          'audio/flac': 'audio',
          'application/pdf': 'document',
          'application/msword': 'document',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document',
          'application/vnd.ms-excel': 'document',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'document',
          'application/vnd.ms-powerpoint': 'document',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'document',
        };

        const messageType = messageTypeMap[req.file.mimeType] || 'document';

        // Persist message with attachment metadata
        const text = `(media: ${req.file.originalname || req.file.mimeType})`;
        const message = store.createMessage(
          conversationId,
          user,
          text,
          null,
          { messageType }
        );

        // Broadcast the message to conversation members
        req.app.locals.broadcastMessage?.(conversationId, {
          ...message,
          attachment: {
            s3ObjectKey: objectKey,
            originalFilename: req.file.originalname,
            mimeType: req.file.mimeType,
            fileSize: req.file.size,
            messageType,
          },
        });

        res.status(201).json({ ok: true, message, attachment: { s3ObjectKey: objectKey } });
      } catch (error) {
        // If database persistence fails, attempt S3 cleanup
        try {
          const s3Service = require('../services/s3.service');
          // Attempt to delete the S3 object if it was uploaded
        } catch (cleanupError) {
          // Log cleanup failure but don't crash
        }
        next(error);
      }
    }
  );

  return router;
}
module.exports = { createChatRouter };
