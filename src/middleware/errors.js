'use strict';

function notFound(req, res) {
  res.status(404).type('text/plain').send('404 — Page not found. Return to /signup to continue.');
}

/**
 * Keep error responses predictable and never leak stack traces.
 * Request bodies (which can contain passwords) are never logged.
 */
function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError)) {
    return res.status(400).json({
      ok: false,
      code: 'INVALID_JSON',
      message: 'The request body must be valid JSON.'
    });
  }

  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      message: 'The request body is too large.'
    });
  }

  console.error('[group-chat-app] Unhandled error:', err && err.message ? err.message : 'unknown');

  return res.status(500).json({
    ok: false,
    code: 'INTERNAL_ERROR',
    message: 'Something went wrong on the server. Please try again.'
  });
}

module.exports = { notFound, errorHandler };
