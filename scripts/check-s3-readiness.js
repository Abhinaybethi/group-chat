'use strict';
/**
 * Phase 19G — AWS S3 readiness check.
 *
 * Reports whether Cove is configured for private S3 media storage and, when
 * it is, performs a real upload / retrieval / cleanup cycle with an isolated
 * test object. When S3 is not configured the script reports the exact
 * missing configuration and verifies the private local-media fallback.
 *
 * No AWS resource is ever created: the check only uses an existing bucket.
 *
 * Usage: node scripts/check-s3-readiness.js [--out report.json]
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const outIndex = process.argv.indexOf('--out');
const outFile = outIndex !== -1 ? process.argv[outIndex + 1] : null;

const REQUIRED = [
  { name: 'AWS_S3_BUCKET', purpose: 'Name of the existing private bucket that stores media objects.' },
  { name: 'AWS_REGION', purpose: 'Region of the bucket, e.g. us-east-1. Defaults to us-east-1 when omitted.' },
  { name: 'AWS_ACCESS_KEY_ID', purpose: 'Access key id of an IAM principal that may write to the bucket.' },
  { name: 'AWS_SECRET_ACCESS_KEY', purpose: 'Secret access key of that IAM principal.' }
];

const OPTIONAL = [
  { name: 'AWS_SESSION_TOKEN', purpose: 'Only needed for temporary / STS credentials.' },
  { name: 'AWS_PROFILE', purpose: 'Shared-credentials profile to use instead of static keys.' },
  { name: 'MEDIA_MAX_FILE_SIZE_MB', purpose: 'Upload size ceiling. Defaults to 25.' },
  { name: 'MEDIA_URL_EXPIRY_SECONDS', purpose: 'Lifetime of a signed download URL. Defaults to 900.' },
  { name: 'LOCAL_MEDIA_ROOT', purpose: 'Directory used by the local fallback adapter.' }
];

function envState(name) {
  const value = process.env[name];
  if (value === undefined || value === '') return { present: false };
  return { present: true, length: value.length };
}

(async () => {
  // Load the local .env exactly like the server does.
  require('../src/config/env').loadEnv();

  const s3 = require('../src/services/s3.service');
  const report = {
    storageMode: s3.storageMode,
    s3Enabled: s3.isS3Enabled,
    region: process.env.AWS_REGION || 'us-east-1 (default)',
    bucket: process.env.AWS_S3_BUCKET || null,
    signedUrlExpirySeconds: s3.URL_EXPIRY_SECONDS,
    maxFileSizeMb: Math.round(s3.MAX_FILE_SIZE / (1024 * 1024)),
    required: REQUIRED.map((entry) => ({
      name: entry.name,
      purpose: entry.purpose,
      present: envState(entry.name).present
    })),
    optional: OPTIONAL.map((entry) => ({
      name: entry.name,
      purpose: entry.purpose,
      present: envState(entry.name).present
    })),
    iamPermissionsRequired: [
      's3:PutObject  on arn:aws:s3:::<bucket>/media/*',
      's3:GetObject  on arn:aws:s3:::<bucket>/media/*',
      's3:DeleteObject on arn:aws:s3:::<bucket>/media/*'
    ],
    bucketRequirements: [
      'All four "Block Public Access" settings enabled (no public reads or writes).',
      'No bucket policy or ACL that grants public access to media/*.',
      'Server-side encryption enabled (SSE-S3 or SSE-KMS) is recommended.',
      'Bucket region must match AWS_REGION.',
      'No CORS rule is required: media is rendered with <img>, <video> and <audio> elements.'
    ],
    privateAccess: 'Objects are never exposed publicly. Every read is authorized server-side and handed out as a short-lived signed URL.',
    signedUrlBehavior: 'GET only, valid for MEDIA_URL_EXPIRY_SECONDS seconds, issued on demand through /api/chat/conversations/:conversationId/media/:messageId/url after a conversation-membership check. The URL is a bearer token for the object until it expires.'
  };

  if (s3.isS3Enabled) {
    // Real upload / retrieval / cleanup against the configured bucket.
    const key = 'media/release-check/' + crypto.randomUUID() + '.txt';
    const body = Buffer.from('cove-s3-readiness-' + Date.now(), 'utf8');
    try {
      await s3.uploadFile(key, body, { contentType: 'text/plain', originalname: 'readiness.txt' });
      const url = await s3.getSignedUrl(key);
      const fetched = await fetch(url);
      const bytes = Buffer.from(await fetched.arrayBuffer());
      report.realCycle = {
        upload: 'ok',
        retrievalStatus: fetched.status,
        bytesMatch: bytes.equals(body),
        signedUrlHost: new URL(url).host,
        signedUrlHasSignature: /X-Amz-Signature=/.test(url),
        cleanup: 'pending'
      };
      await s3.deleteFile(key);
      report.realCycle.cleanup = 'ok';
    } catch (error) {
      report.realCycle = { upload: 'failed', error: String(error.message || error).slice(0, 300) };
    }
  } else {
    // S3 is not configured: report exactly what is missing and prove that
    // the private local adapter behaves the same way.
    report.missing = report.required.filter((entry) => !entry.present).map((entry) => entry.name);
    report.reason = report.missing.length === 0
      ? 'AWS_S3_BUCKET is present but the bucket name is empty.'
      : 'Not configured: ' + report.missing.join(', ');

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cove-s3-readiness-'));
    process.env.LOCAL_MEDIA_ROOT = root;
    // Reload the adapter against the isolated directory.
    for (const cached of Object.keys(require.cache)) {
      if (cached.includes(path.join('services', 's3.service'))) delete require.cache[cached];
    }
    const local = require('../src/services/s3.service');
    const key = 'media/readiness/' + crypto.randomUUID() + '.txt';
    const body = Buffer.from('cove-local-media-readiness', 'utf8');
    try {
      await local.uploadFile(key, body, { contentType: 'text/plain', originalname: 'readiness.txt' });
      const read = await local.readLocalFile(key);
      const url = await local.getSignedUrl(key);
      report.localFallback = {
        storageMode: local.storageMode,
        upload: 'ok',
        bytesMatch: read.buffer.equals(body),
        contentType: read.contentType,
        authorizedUrl: url,
        isLocalUrl: url.startsWith('/api/chat/media/'),
        cleanup: 'pending'
      };
      await local.deleteFile(key);
      report.localFallback.cleanup = 'ok';
      report.localFallback.deleted = !fs.existsSync(path.join(root, key));
    } catch (error) {
      report.localFallback = { upload: 'failed', error: String(error.message || error).slice(0, 300) };
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }

  const serialized = JSON.stringify(report, null, 2);
  if (outFile) fs.writeFileSync(outFile, serialized, 'utf8');
  console.log(serialized);
})();
