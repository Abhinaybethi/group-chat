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
      // Media uploads are multipart/form-data; every other POST must be JSON.
      const isMultipartUpload = /\/media$/.test(req.path) && req.is('multipart/form-data');
      if (!isMultipartUpload && !req.is('application/json')) {
        return res.status(415).json({ ok: false, code: 'JSON_REQUIRED' });
      }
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
    const rawName = typeof req.body?.groupName === 'string' ? req.body.groupName
      : typeof req.body?.name === 'string' ? req.body.name : '';
    const groupName = rawName.trim();
    if (!groupName) return res.status(422).json({ ok: false, code: 'INVALID_GROUP_NAME' });
    if (groupName.length > 80) return res.status(422).json({ ok: false, code: 'INVALID_GROUP_NAME' });
    if (groupName === req.chatUser.fullName) return res.status(400).json({ ok: false, code: 'SELF_GROUP' });
    const requestedMembers = Array.isArray(req.body?.members) ? req.body.members : [];
    if (requestedMembers.length > 100) return res.status(422).json({ ok: false, code: 'TOO_MANY_MEMBERS' });
    // Membership candidates must be real registered users (excluding the creator).
    const memberIds = requestedMembers
      .filter((id) => typeof id === 'string' && id && id !== req.chatUser.id)
      .filter((id) => !!store.findUserById(id))
      .slice(0, 100);
    const group = store.createGroupConversation(groupName, req.chatUser.id, memberIds);
    if (!group) return res.status(400).json({ ok: false, code: 'INVALID_CONVERSATION' });
    // The new members have to learn about the group right away: without this
    // notification they would only see it after a manual page reload.
    req.app.locals.notifyUsers?.(memberIds, 'conversation:added', {
      conversation: { id: group.id, name: group.name, type: 'group' }
    });
    return res.status(201).json({ ok: true, group, conversation: group });
  });

  router.post('/conversations/community', (req, res) => {
    if (!rateLimitLookup(req.chatUser.id)) return res.status(429).json({ ok: false, code: 'RATE_LIMITED' });
    const rawName = typeof req.body?.name === 'string' ? req.body.name
      : typeof req.body?.communityName === 'string' ? req.body.communityName : '';
    const name = rawName.trim();
    if (!name) return res.status(422).json({ ok: false, code: 'INVALID_COMMUNITY_NAME' });
    if (name.length > 80) return res.status(422).json({ ok: false, code: 'INVALID_COMMUNITY_NAME' });
    const community = store.createCommunityConversation(name, req.chatUser.id);
    if (!community) return res.status(400).json({ ok: false, code: 'INVALID_CONVERSATION' });
    return res.status(201).json({ ok: true, community, conversation: community });
  });

  router.use('/conversations/:id/messages', (req, res, next) => {
    if (!store.canAccessConversation(req.params.id, req.chatUser.id)) {
      const exists = store.hasConversation(req.params.id);
      return res.status(exists ? 403 : 404).json({ ok: false, code: exists ? 'FORBIDDEN' : 'CHAT_NOT_FOUND' });
    }
    next();
  });

  router.get('/conversations/:id/messages', (req, res) => res.json({ ok: true, messages: store.listMessages(req.params.id) }));

  // GET /api/chat/conversations/:id/archived-messages
  // Messages older than the retention window are kept in the archive table.
  // They stay readable for authorized members, with the same pagination
  // cursor semantics as the active history.
  router.get('/conversations/:id/archived-messages', (req, res) => {
    const conversationId = req.params.id;
    if (!store.hasConversation(conversationId)) {
      return res.status(404).json({ ok: false, code: 'CHAT_NOT_FOUND' });
    }
    if (!store.canAccessConversation(conversationId, req.chatUser.id)) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN' });
    }
    const parsedLimit = Number.parseInt(req.query.limit, 10);
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 200) : 50;
    const beforeCreatedAt = typeof req.query.beforeCreatedAt === 'string' && req.query.beforeCreatedAt
      ? req.query.beforeCreatedAt
      : null;
    const beforeId = typeof req.query.beforeId === 'string' ? req.query.beforeId : null;
    const before = beforeCreatedAt ? { createdAt: beforeCreatedAt, id: beforeId } : null;
    const page = store.listArchivedMessages(conversationId, { limit, before });
    return res.json({
      ok: true,
      messages: page.messages,
      count: page.messages.length,
      hasMore: page.hasMore,
      total: store.countArchivedMessages(conversationId)
    });
  });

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

  router.get('/groups/:id/members', (req, res) => {
    const group = store.getGroup(req.params.id);
    if (!group) return res.status(404).json({ ok: false, code: 'CHAT_NOT_FOUND' });
    if (!store.canAccessConversation(req.params.id, req.chatUser.id)) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN' });
    }
    return res.json({ ok: true, members: group.members });
  });

  router.post('/groups/:id/members', (req, res) => {
    const groupId = req.params.id;
    if (!store.getGroup(groupId)) return res.status(404).json({ ok: false, code: 'CHAT_NOT_FOUND' });
    if (!store.canAccessConversation(groupId, req.chatUser.id)) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN' });
    }
    const { add, remove } = req.body || {};
    if (Array.isArray(add)) {
      const result = store.addMembersToGroup(groupId, add, req.chatUser.id);
      if (!result.ok) {
        const status = result.code === 'FORBIDDEN' ? 403 : 400;
        return res.status(status).json({ ok: false, code: result.code });
      }
      return res.json({ ok: true, added: result.added, memberCount: result.memberCount, group: store.getGroup(groupId) });
    }
    if (Array.isArray(remove) && remove.length) {
      const result = store.removeMemberFromGroup(groupId, remove[0], req.chatUser.id);
      if (!result.ok) {
        const status = result.code === 'FORBIDDEN' ? 403 : result.code === 'CHAT_NOT_FOUND' ? 404 : 400;
        return res.status(status).json({ ok: false, code: result.code });
      }
      return res.json({ ok: true, removed: result.removed, memberCount: result.memberCount, group: store.getGroup(groupId) });
    }
    return res.status(400).json({ ok: false, code: 'MISSING_PARAMS' });
  });

  router.patch('/groups/:id', (req, res) => {
    const groupId = req.params.id;
    if (!store.getGroup(groupId)) return res.status(404).json({ ok: false, code: 'CHAT_NOT_FOUND' });
    const result = store.renameGroup(groupId, req.body && req.body.name, req.chatUser.id);
    if (!result.ok) {
      const status = result.code === 'FORBIDDEN' ? 403 : result.code === 'CHAT_NOT_FOUND' ? 404 : 422;
      return res.status(status).json({ ok: false, code: result.code });
    }
    return res.json({ ok: true, group: result.group });
  });

  router.post('/groups/:id/leave', (req, res) => {
    const groupId = req.params.id;
    if (!store.getGroup(groupId)) return res.status(404).json({ ok: false, code: 'CHAT_NOT_FOUND' });
    const result = store.leaveGroup(groupId, req.chatUser.id);
    if (!result.ok) {
      const status = result.code === 'CHAT_NOT_FOUND' ? 404 : 400;
      return res.status(status).json({ ok: false, code: result.code });
    }
    return res.json({ ok: true, left: result.left });
  });

  // Bound concurrent upload memory usage (multer memoryStorage buffers full file).
  let inFlightUploads = 0;
  const MAX_CONCURRENT_UPLOADS = Number(process.env.MAX_CONCURRENT_UPLOADS || 2);

  function acquireUploadSlot(req, res, next) {
    if (inFlightUploads >= MAX_CONCURRENT_UPLOADS) {
      return res.status(429).json({ ok: false, code: 'UPLOAD_BUSY', message: 'Too many uploads in progress. Please retry.' });
    }
    inFlightUploads += 1;
    let released = false;
    const release = () => { if (released) return; released = true; inFlightUploads = Math.max(0, inFlightUploads - 1); };
    res.on('finish', release);
    res.on('close', release);
    next();
  }

  // POST /api/conversations/:conversationId/media - Upload media attachment
  router.post('/conversations/:conversationId/media',
    acquireUploadSlot,
    mediaService.upload.single('file'),
    async (req, res, next) => {
      try {
        if (!req.file) {
          return res.status(400).json({ ok: false, code: 'NO_FILE_UPLOADED' });
        }
        if (!req.file.size || req.file.size < 1) {
          return res.status(400).json({ ok: false, code: 'EMPTY_FILE' });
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
          // Nothing was written to the store yet, so there is nothing to clean up.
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

        const ext = extensionMap[req.file.mimetype] || '.bin';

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
          contentType: req.file.mimetype,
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

        const messageType = messageTypeMap[req.file.mimetype] || 'document';

        // Persist message together with attachment metadata so the media stays
        // reachable after a refresh and through the archive job.
        const text = `(media: ${req.file.originalname || req.file.mimetype})`;
        const attachment = {
          s3ObjectKey: objectKey,
          originalFilename: req.file.originalname,
          mimeType: req.file.mimetype,
          fileSize: req.file.size,
          messageType
        };
        const message = store.createMessage(
          conversationId,
          user,
          text,
          null,
          { messageType, attachment }
        );

        // Issue an initial short-lived signed URL so the sender can render the
        // attachment immediately. Clients refresh it through /media/:messageId/url.
        let signedUrl = null;
        try {
          signedUrl = await require('../services/s3.service').getSignedUrl(objectKey);
        } catch (signError) {
          signedUrl = null;
        }

        // Broadcast the message to conversation members
        req.app.locals.broadcastMessage?.(conversationId, { ...message, attachment, signedUrl });

        res.status(201).json({
          ok: true,
          message,
          attachment: { ...attachment, signedUrl }
        });
      } catch (error) {
        next(error);
      }
    }
  );

  // GET /api/chat/conversations/:conversationId/media/:messageId/url
  // Refresh (or fetch) a short-lived signed URL for one attachment.
  router.get('/conversations/:conversationId/media/:messageId/url', async (req, res) => {
    const { conversationId, messageId } = req.params;
    if (!store.getConversation(conversationId)) return res.status(404).json({ ok: false, code: 'CHAT_NOT_FOUND' });
    if (!store.canAccessConversation(conversationId, req.chatUser.id)) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN' });
    }
    const message = store.listMessages(conversationId).find((m) => m.id === messageId)
      || store.findArchivedMessage(conversationId, messageId);
    if (!message || !message.attachment || !message.attachment.s3ObjectKey) {
      return res.status(404).json({ ok: false, code: 'NO_ATTACHMENT' });
    }
    try {
      const signedUrl = await require('../services/s3.service').getSignedUrl(message.attachment.s3ObjectKey);
      return res.json({ ok: true, signedUrl, attachment: message.attachment, expiresInSeconds: 900 });
    } catch (error) {
      return res.status(500).json({ ok: false, code: 'S3_ERROR' });
    }
  });

  // GET /api/chat/media/* - Stream a locally stored attachment.
  // Only used when AWS_S3_BUCKET is not configured; S3 deployments serve the
  // equivalent bytes through short-lived signed URLs instead.
  router.get('/media/{*objectPath}', async (req, res) => {
    const s3Service = require('../services/s3.service');
    if (s3Service.isS3Enabled) return res.status(404).json({ ok: false, code: 'NOT_FOUND' });
    // Express 5 exposes wildcard params as an array of segments.
    const rawParam = req.params.objectPath;
    const raw = Array.isArray(rawParam) ? rawParam.join('/') : String(rawParam || '');
    const key = raw.split('/').map((segment) => {
      try { return decodeURIComponent(segment); } catch { return segment; }
    }).join('/');
    // Object keys are namespaced as media/<conversationId>/<userId>/<file>.
    const parts = key.split('/');
    if (parts.length < 4 || parts[0] !== 'media') {
      return res.status(400).json({ ok: false, code: 'INVALID_OBJECT_KEY' });
    }
    const conversationId = parts[1];
    if (!store.getConversation(conversationId)) return res.status(404).json({ ok: false, code: 'CHAT_NOT_FOUND' });
    if (!store.canAccessConversation(conversationId, req.chatUser.id)) {
      return res.status(403).json({ ok: false, code: 'FORBIDDEN' });
    }
    try {
      const { buffer, contentType, originalname } = await s3Service.readLocalFile(key);
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Cache-Control', 'private, max-age=600');
      res.setHeader('Content-Disposition', `inline; filename="${String(originalname || 'attachment').replace(/"/g, '')}"`);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.status(200).send(buffer);
    } catch (error) {
      return res.status(404).json({ ok: false, code: 'NOT_FOUND' });
    }
  });

  // Translate Multer validation failures into explicit API errors. Registered
  // as router-level error middleware so it only runs when an error is raised
  // (the normal request path is never affected).
  router.use((err, req, res, next) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ ok: false, code: 'FILE_TOO_LARGE' });
      }
      if (err.code === 'LIMIT_UNEXPECTED_FILE') {
        return res.status(400).json({ ok: false, code: 'INVALID_FILE_FIELD' });
      }
      return res.status(400).json({ ok: false, code: 'INVALID_FILE' });
    }
    if (/Unsupported file type/i.test(err.message || '')) {
      return res.status(415).json({ ok: false, code: 'INVALID_FILE_TYPE' });
    }
    if (/File size exceeds/i.test(err.message || '')) {
      return res.status(413).json({ ok: false, code: 'FILE_TOO_LARGE' });
    }
    return next(err);
  });

  return router;
}
module.exports = { createChatRouter };
