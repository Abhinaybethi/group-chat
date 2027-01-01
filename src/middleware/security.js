'use strict';

function s3Origin() {
  const bucket = process.env.AWS_S3_BUCKET;
  const region = process.env.AWS_REGION || 'us-east-1';
  if (!bucket) return null;
  // Virtual-hosted-style S3 object URL origin used by presigned URLs.
  // Validate characters to avoid injecting unexpected CSP sources.
  if (!/^[a-z0-9.-]+$/.test(bucket) || !/^[a-z0-9-]+$/.test(region)) return null;
  return `https://${bucket}.s3.${region}.amazonaws.com`;
}

/**
 * Baseline security headers for a small, self-contained application.
 * No third-party scripts/styles are used, so the policy can stay strict.
 * When S3 media storage is configured, only the exact bucket origin is allowed
 * for media/image loading (presigned URLs). Scripts remain 'self' only.
 */
function securityHeaders(req, res, next) {
  const mediaOrigin = s3Origin();
  const imgSrc = ["'self'", 'data:'];
  const mediaSrc = ["'self'"];
  const connectSrc = ["'self'"];
  if (mediaOrigin) {
    imgSrc.push(mediaOrigin);
    mediaSrc.push(mediaOrigin);
    // Signed media URLs are used as element sources (img/video/audio) and as
    // download links. No wildcard AWS domains; only the configured bucket.
  }
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      `img-src ${imgSrc.join(' ')}`,
      `media-src ${mediaSrc.join(' ')}`,
      "font-src 'self'",
      `connect-src ${connectSrc.join(' ')}`,
      "form-action 'self'",
      "base-uri 'none'",
      "object-src 'none'",
      "frame-ancestors 'none'"
    ].join('; ')
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if (req.path === '/chat') {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
  } else {
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  }
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  next();
}

module.exports = securityHeaders;
module.exports.s3Origin = s3Origin;
