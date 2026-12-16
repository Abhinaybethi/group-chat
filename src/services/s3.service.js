'use strict';

const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');

const s3 = new S3Client({
  region: process.env.AWS_REGION,
  accessKeyId: process.env.AWS_ACCESS_KEY_ID,
  secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
});

const BUCKET = process.env.AWS_S3_BUCKET;
const MAX_FILE_SIZE = parseInt(process.env.MEDIA_MAX_FILE_SIZE_MB) * 1024 * 1024;
const URL_EXPIRY_SECONDS = parseInt(process.env.MEDIA_URL_EXPIRY_SECONDS) || 900;

if (!BUCKET) {
  throw new Error('AWS_S3_BUCKET environment variable is not defined');
}

/**
 * Upload a file to S3.
 * @param {string} key - S3 object key
 * @param {Buffer} buffer - File content
 * @param {object} options - Upload options
 * @param {string} options.contentType - MIME type
 * @param {string} options.originalname - Original filename
 * @returns {Promise<string>} S3 key
 */
async function uploadFile(key, buffer, { contentType, originalname }) {
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: buffer,
    ContentType: contentType,
    Metadata: {
      originalname: originalname || '',
    },
  });

  await s3.send(command);
  return key;
}

/**
 * Generate a temporary signed URL for downloading an S3 object.
 * @param {string} key - S3 object key
 * @returns {Promise<string>} Signed URL valid for URL_EXPIRY_SECONDS
 */
async function getSignedUrl(key) {
  const command = new GetObjectCommand({
    Bucket: BUCKET,
    Key: key,
  });

  return getSignedUrl(s3, command, { expiresIn: URL_EXPIRY_SECONDS });
}

/**
 * Delete an object from S3.
 * @param {string} key - S3 object key
 * @returns {Promise<void>}
 */
async function deleteFile(key) {
  const command = new DeleteObjectCommand({
    Bucket: BUCKET,
    Key: key,
  });

  await s3.send(command);
}

/**
 * Generate a unique S3 object key for a media message.
 * @param {string} conversationId - Conversation ID
 * @param {string} userId - Sender user ID
 * @param {string} timestamp - Timestamp string
 * @param {string} ext - File extension
 * @returns {string} Unique S3 key
 */
function generateObjectKey(conversationId, userId, timestamp, ext) {
  return `media/${conversationId}/${userId}/${timestamp}-${crypto.randomUUID()}${ext}`;
}

// Add crypto require at top
const crypto = require('crypto');

module.exports = {
  uploadFile,
  getSignedUrl,
  deleteFile,
  generateObjectKey,
  MAX_FILE_SIZE,
  URL_EXPIRY_SECONDS,
};