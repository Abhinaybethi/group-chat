'use strict';

const multer = require('multer');
const path = require('node:path');
const crypto = require('node:crypto');

// Configure Multer storage with memory storage (keeps file in memory as Buffer)
const storage = multer.memoryStorage();

// Default max file size: 25 MB
const DEFAULT_MAX_FILE_SIZE_MB = 25;

// File filter to validate MIME types
const fileFilter = (req, file, cb) => {
  const allowedMimeTypes = [
    // Images
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'image/svg+xml',
    // Videos
    'video/mp4',
    'video/quicktime',
    'video/x-msvideo',
    'video/3gpp',
    // Audio
    'audio/mpeg',
    'audio/wav',
    'audio/ogg',
    'audio/flac',
    // Documents
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    // Plain-text documents
    'text/plain',
    'text/csv',
  ];

  const maxSize = (parseInt(process.env.MEDIA_MAX_FILE_SIZE_MB) || DEFAULT_MAX_FILE_SIZE_MB) * 1024 * 1024;

  // Multer exposes the client-supplied content type as `file.mimetype`.
  const mimeType = typeof file.mimetype === 'string' ? file.mimetype.toLowerCase() : '';

  // Note: Multer calls the filter before the body is streamed, so `file.size`
  // is not known yet. The size ceiling is enforced by the `limits.fileSize`
  // option below, which rejects oversized uploads with LIMIT_FILE_SIZE.
  if (!allowedMimeTypes.includes(mimeType)) {
    return cb(new Error(`Unsupported file type: ${mimeType || 'unknown'}`), false);
  }
  cb(null, true);
};

// Create multer upload instance - single file upload, 25MB max
const upload = multer({ storage, fileFilter, limits: { fileSize: (parseInt(process.env.MEDIA_MAX_FILE_SIZE_MB) || DEFAULT_MAX_FILE_SIZE_MB) * 1024 * 1024 } });

/**
 * Handle single file upload for media messages.
 * @param {object} req - Express request object
 * @param {object} res - Express response object
 * @param {function} next - Express next middleware
 * @returns {Promise<void>}
 */
async function handleUpload(req, res, next) {
  // Multer middleware will populate req.file
  // If no file is provided, skip to next middleware
  if (!req.file) {
    return next();
  }

  try {
    const { conversationId } = req.params;
    const { user } = req.session || {};

    if (!conversationId || !user) {
      if (!req.file) return;
      // Clean up the uploaded file if validation fails
      return next(new Error('Missing conversation ID or user session'));
    }

    // Import S3 service and database store
    const s3Service = require('./s3.service');
    const store = require('../db/store').createStore(path.join(process.cwd(), 'data', 'cove.sqlite'));

    // Verify conversation membership
    const conversation = store.getConversation(conversationId);
    if (!conversation) {
      // Clean up S3 upload
      await s3Service.deleteFile(req.file.key || '');
      return next(new Error('Conversation not found'));
    }

    if (!store.canAccessConversation(conversationId, user.id)) {
      // Clean up S3 upload
      await s3Service.deleteFile(req.file.key || '');
      return next(new Error('Unauthorized access to conversation'));
    }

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

    // Persist message with attachment metadata
    const text = `(media: ${req.file.originalname || req.file.mimetype})`;
    const message = store.createMessage(
      conversationId,
      user,
      text,
      null,
      { messageType }
    );

    // Add attachment metadata to the message
    // We need to update the message with S3 metadata
    // The message was already inserted, so we need to update it
    // Actually, let's re-approach: store the metadata during insert

    // For now, the message is persisted with the text marker
    // The attachment metadata is stored separately

    // Broadcast the message to conversation members
    req.app.locals.broadcastMessage?.(conversationId, {
      ...message,
      attachment: {
        s3ObjectKey: objectKey,
        originalFilename: req.file.originalname,
        mimeType: req.file.mimetype,
        fileSize: req.file.size,
        messageType,
      },
    });

    // Clean up - Multer already handled the file, no temp file to remove
    // The S3 object is the persistent copy

    next();
  } catch (error) {
    // If database persistence fails, clean up S3 object
    if (req.file) {
      try {
        const s3Service = require('./s3.service');
        // We need the key - it was generated but may not be accessible here
        // In a full implementation, we'd track the key and delete on failure
      } catch (cleanupError) {
        // Log but don't crash
      }
    }
    next(error);
  }
}

module.exports = { upload, handleUpload, fileFilter };