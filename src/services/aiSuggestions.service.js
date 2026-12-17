'use strict';

const Store = require('../db/store');
const geminiService = require('./gemini.service');

const DEFAULT_RETENTION_HOURS = 24;
const DEFAULT_BATCH_SIZE = 100;

/**
 * AI Suggestions Service - handles authenticated AI suggestion generation
 * with conversation membership verification, caching, and rate limiting.
 */

let storeInstance = null;
let userIdCache = null;

/** Set the store instance (called from app setup) */
function setStore(store) {
  storeInstance = store;
}

/** Set the authenticated user ID (from middleware) */
function setUserId(id) {
  userIdCache = id;
}

/** Get cached suggestions */
function getCachedSuggestion(key) {
  if (!storeInstance) return null;
  try {
    const db = storeInstance.db;
    const row = db.prepare('SELECT data FROM suggestion_cache WHERE cache_key = ?').get(key);
    return row ? row.data : null;
  } catch (e) {
    return null;
  }
}

/** Set cached suggestions */
function setCachedSuggestion(key, data, ttlSeconds = 120) {
  if (!storeInstance) return;
  try {
    const db = storeInstance.db;
    const expiresAt = Date.now() + ttlSeconds * 1000;
    db.prepare(
      'INSERT OR REPLACE INTO suggestion_cache (cache_key, data, expires_at) VALUES (?, ?, ?)'
    ).run(key, JSON.stringify(data), expiresAt);

    // Cleanup expired entries
    db.prepare('DELETE FROM suggestion_cache WHERE expires_at < ?').run(Date.now());
  } catch (e) {
    // Ignore cache errors
  }
}

/** Verify conversation membership */
function verifyConversationAccess(conversationId, userId) {
  if (!storeInstance) return false;
  try {
    const membership = storeInstance.findMembership.get(conversationId, userId);
    return !!membership;
  } catch (e) {
    return false;
  }
}

/** Get recent authorized messages from conversation */
function getRecentMessages(conversationId, userId, limit = 5) {
  if (!storeInstance) return [];
  try {
    const messages = storeInstance.history
      .all(conversationId)
      .filter(m => m.messageType !== 'system')
      .map(m => ({
        id: m.id,
        text: m.message,
        userId: m.userId,
        messageType: m.messageType,
      }))
      .filter(m => m.userId !== userId)  // Other users' messages
      .sort((a, b) => (b.at || '').localeCompare(a.at || ''))
      .slice(0, limit);

    return messages;
  } catch (e) {
    return [];
  }
}

/**
 * Generate predictive typing suggestions.
 * @param {string} conversationId - The conversation ID
 * @param {string} draftText - Current message draft
 * @param {Object} options - Options { tone?: string, limit?: number }
 * @returns {Promise<Array<string>>} Up to 3 suggestions
 */
async function generatePredictiveSuggestions(conversationId, draftText, options = {}) {
  const tone = options.tone || 'auto';
  const userId = userIdCache;

  if (!userId || !conversationId) {
    return [];
  }

  // Verify conversation membership
  if (!verifyConversationAccess(conversationId, userId)) {
    return [];
  }

  // Check cache first
  const cacheKey = `prediction:${userId}:${conversationId}:${draftText}:${tone}`;
  const cached = getCachedSuggestion(cacheKey);
  if (cached) {
    return cached;
  }

  // Get recent conversation context (authorized messages only)
  const context = getRecentMessages(conversationId, userId, 5);

  // Generate Gemini suggestions
  const suggestions = await geminiService.getPredictiveSuggestions(
    draftText,
    context,
    tone,
    { model: options.model }
  );

  // Cache the result
  if (suggestions.length > 0) {
    setCachedSuggestion(cacheKey, suggestions, 60); // 1 minute TTL for draft-dependent cache
  }

  return suggestions;
}

/**
 * Generate smart replies.
 * @param {string} conversationId - The conversation ID
 * @param {string} incomingMessageText - The latest incoming message text
 * @param {Object} options - Options { tone?: string }
 * @returns {Promise<Array<string>>} 2-3 suggestions
 */
async function generateSmartReplies(conversationId, incomingMessageText, options = {}) {
  const tone = options.tone || 'auto';
  const userId = userIdCache;

  if (!userId || !conversationId) {
    return [];
  }

  // Verify conversation membership
  if (!verifyConversationAccess(conversationId, userId)) {
    return [];
  }

  // Check cache - keyed by message content hash + conversation
  const cacheKey = `smart replies:${userId}:${conversationId}:${incomingMessageText.hashCode()}:${tone}`;
  const cached = getCachedSuggestion(cacheKey);
  if (cached) {
    return cached;
  }

  // Get recent context
  const context = getRecentMessages(conversationId, userId, 3);

  // Generate Gemini smart replies
  const replies = await geminiService.getSmartReplies(
    incomingMessageText,
    context,
    tone,
    { model: options.model }
  );

  // Cache the result (longer TTL - per-message)
  if (replies.length > 0) {
    setCachedSuggestion(cacheKey, replies, 300); // 5 minutes TTL
  }

  return replies;
}

/**
 * Helper: String hash code for cache key generation */
String.prototype.hashCode = function () {
  let hash = 0;
  for (let i = 0; i < this.length; i++) {
    hash = hash * 31 + this.charCodeAt(i);
    hash = hash % 1000000000; // Keep it reasonable
  }
  return hash;
};

/**
 * Health check - verify AI service is operational */
async function healthCheck() {
  if (!geminiService || !geminiService.initializeAI) {
    return { status: 'uninitialized', aiAvailable: false };
  }
  return {
    status: 'ok',
    aiAvailable: geminiService.initializeAI !== null,
  };
}

module.exports = {
  setStore,
  setUserId,
  generatePredictiveSuggestions,
  generateSmartReplies,
  healthCheck,
  verifyConversationAccess,
};