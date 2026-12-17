'use strict';

const rateLimit = require('express-rate-limit');

// Per-user rate limit for AI suggestions (max 20 requests per minute globally)
// Per-conversation stricter limit for predictive typing
const globalAILimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 20, // 20 AI requests per minute per user
  message: {
    ok: false,
    code: 'RATE_LIMITED',
    error: 'Too many AI requests. Please wait a moment before trying again.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Per-conversation predictive typing limit (max 5 requests per minute)
const predictiveTypingLimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 5, // 5 predictive typing requests per conversation per minute
  message: {
    ok: false,
    code: 'RATE_LIMITED',
    error: 'Too many predictive typing requests. Please slow down.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Per-conversation smart replies limit (max 3 requests per minute)
const smartRepliesLimit = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 3, // 3 smart replies requests per conversation per minute
  message: {
    ok: false,
    code: 'RATE_LIMITED',
    error: 'Too many smart replies requests. Please slow down.',
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Route-specific rate limit middleware for AI endpoints */
function applyAILimit(endpoint) {
  switch (endpoint) {
    case 'predict':
      return predictiveTypingLimit;
    case 'smart-replies':
      return smartRepliesLimit;
    default:
      return globalAILimit;
  }
}

module.exports = {
  applyAILimit,
  globalAILimit,
  predictiveTypingLimit,
  smartRepliesLimit,
};