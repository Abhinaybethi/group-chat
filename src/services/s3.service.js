'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const BUCKET = process.env.AWS_S3_BUCKET;
const REGION = process.env.AWS_REGION || 'us-east-1';
const MAX_FILE_SIZE = (parseInt(process.env.MEDIA_MAX_FILE_SIZE_MB, 10) || 25) * 1024 * 1024;
const URL_EXPIRY_SECONDS = parseInt(process.env.MEDIA_URL_EXPIRY_SECONDS, 10) || 900;
const LOCAL_MEDIA_ROOT = process.env.LOCAL_MEDIA_ROOT
  || path.join(process.cwd(), 'data', 'media');

// ---------------------------------------------------------------------------
// Storage adapter
//
// Explicit mode: MEDIA_STORAGE_MODE=local|s3|auto (default: auto).
// - auto: S3 when AWS_S3_BUCKET is configured, otherwise local (dev/test).
// - s3:   requires AWS_S3_BUCKET; fails fast if missing.
// - local: private on-disk store.
// Production safety: never silently fall back to local disk in production
// unless MEDIA_STORAGE_MODE=local is explicitly set.
// ---------------------------------------------------------------------------
const requestedMode = String(process.env.MEDIA_STORAGE_MODE || 'auto').toLowerCase();
const explicitLocal = requestedMode === 'local';
const explicitS3 = requestedMode === 's3';
const hasBucket = Boolean(BUCKET);
let useS3 = false;
if (explicitS3) {
  if (!hasBucket) throw new Error('MEDIA_STORAGE_MODE=s3 requires AWS_S3_BUCKET');
  useS3 = true;
} else if (explicitLocal) {
  useS3 = false;
} else {
  useS3 = hasBucket;
}
if (!useS3 && process.env.NODE_ENV === 'production' && !explicitLocal) {
  throw new Error('Refusing implicit local media storage in production. Set MEDIA_STORAGE_MODE=s3 (with AWS_S3_BUCKET) or MEDIA_STORAGE_MODE=local explicitly.');
}

let s3 = null;
let getSignedUrlImpl = null;

if (useS3) {
  const { S3Client } = require('@aws-sdk/client-s3');
  const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
  const options = { region: REGION };
  // Use explicit credentials only when both are provided (local/dev). In
  // production on EC2, omit them so the AWS SDK default credential provider
  // chain can use the attached IAM role (IMDSv2) without static keys.
  const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
  const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
  if (accessKeyId && secretAccessKey) {
    options.credentials = { accessKeyId, secretAccessKey };
  }
  s3 = new S3Client(options);
  getSignedUrlImpl = getSignedUrl;
}

/**
 * Storage mode: 's3' when AWS is configured, 'local' otherwise.
 */
const storageMode = useS3 ? 's3' : 'local';

/**
 * Resolve a local object key to an absolute path inside the private root.
 * Rejects path traversal attempts.
 */
function resolveLocalPath(key) {
  const normalized = String(key || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const absolute = path.resolve(LOCAL_MEDIA_ROOT, normalized);
  const root = path.resolve(LOCAL_MEDIA_ROOT);
  if (absolute !== root && !absolute.startsWith(root + path.sep)) {
    throw new Error('INVALID_OBJECT_KEY');
  }
  return absolute;
}

/**
 * Upload a file to the configured store.
 * @param {string} key - object key
 * @param {Buffer} buffer - file content
 * @param {{contentType: string, originalname: string}} options
 * @returns {Promise<string>} the object key
 */
async function uploadFile(key, buffer, { contentType, originalname } = {}) {
  if (!useS3) {
    const target = resolveLocalPath(key);
    await fs.promises.mkdir(path.dirname(target), { recursive: true });
    await fs.promises.writeFile(target, buffer);
    // Sidecar metadata keeps the content type and original filename.
    await fs.promises.writeFile(
      target + '.meta.json',
      JSON.stringify({ contentType: contentType || 'application/octet-stream', originalname: originalname || '' }),
      'utf8'
    );
    return key;
  }
  const { PutObjectCommand } = require('@aws-sdk/client-s3');
  const command = new PutObjectCommand({
    Bucket: BUCKET,
    Key: key,
    Body: buffer,
    ContentType: contentType,
    Metadata: { originalname: originalname || '' },
    ServerSideEncryption: 'AES256'
  });
  await s3.send(command);
  return key;
}

/**
 * Produce a temporary, authorized URL for downloading an object.
 * @param {string} key - object key
 * @returns {Promise<string>} URL valid for URL_EXPIRY_SECONDS
 */
async function getSignedUrl(key) {
  if (!key) throw new Error('MISSING_OBJECT_KEY');
  if (!useS3) {
    // Local mode: the authorized media endpoint enforces membership before
    // streaming the bytes, so the URL is only usable by a signed-in member.
    return '/api/chat/media/' + key.split('/').map(encodeURIComponent).join('/');
  }
  const { GetObjectCommand } = require('@aws-sdk/client-s3');
  const command = new GetObjectCommand({ Bucket: BUCKET, Key: key });
  return getSignedUrlImpl(s3, command, { expiresIn: URL_EXPIRY_SECONDS });
}

/**
 * Delete an object from the store.
 * @param {string} key - object key
 */
async function deleteFile(key) {
  if (!key) return;
  if (!useS3) {
    const target = resolveLocalPath(key);
    await fs.promises.rm(target, { force: true });
    await fs.promises.rm(target + '.meta.json', { force: true });
    return;
  }
  const { DeleteObjectCommand } = require('@aws-sdk/client-s3');
  await s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: key }));
}

/**
 * Read an object from the local store.
 * @param {string} key - object key
 * @returns {Promise<{buffer: Buffer, contentType: string, originalname: string}>}
 */
async function readLocalFile(key) {
  const target = resolveLocalPath(key);
  const buffer = await fs.promises.readFile(target);
  let meta = { contentType: 'application/octet-stream', originalname: '' };
  try {
    meta = { ...meta, ...JSON.parse(await fs.promises.readFile(target + '.meta.json', 'utf8')) };
  } catch {
    // Metadata sidecar is optional.
  }
  return { buffer, contentType: meta.contentType, originalname: meta.originalname };
}

/**
 * Resolve a conversation + user + timestamp into a unique object key.
 */
function generateObjectKey(conversationId, userId, timestamp, ext) {
  return `media/${conversationId}/${userId}/${timestamp}-${crypto.randomUUID()}${ext}`;
}

module.exports = {
  uploadFile,
  getSignedUrl,
  deleteFile,
  readLocalFile,
  generateObjectKey,
  isS3Enabled: useS3,
  storageMode,
  MAX_FILE_SIZE,
  URL_EXPIRY_SECONDS,
  LOCAL_MEDIA_ROOT
};
