'use strict';

const geminiService = require('./gemini.service');

/**
 * AI Suggestions Service - handles authenticated AI suggestion generation
 * with conversation membership verification, caching, and rate limiting.
 *
 * The authenticated user is always passed explicitly by the caller. There is
 * no shared mutable "current user" state, so concurrent requests from
 * different users can never observe each other's identity.
 */

let storeInstance = null;

/** Set the store instance (called from app setup) */
function setStore(store) {
  storeInstance = store;
}

/** Get cached suggestions */
function getCachedSuggestion(key) {
  if (!storeInstance) return null;
  try {
    const row = storeInstance.getSuggestionCache(key);
    if (!row) return null;
    return JSON.parse(row.data);
  } catch (e) {
    return null;
  }
}

/** Set cached suggestions */
function setCachedSuggestion(key, data, ttlSeconds = 120) {
  if (!storeInstance) return;
  try {
    storeInstance.setSuggestionCache(key, JSON.stringify(data), Date.now() + ttlSeconds * 1000);
  } catch (e) {
    // Ignore cache errors — suggestions still work without the cache.
  }
}

/** Verify conversation membership */
function verifyConversationAccess(conversationId, userId) {
  if (!storeInstance || !conversationId || !userId) return false;
  try {
    return storeInstance.canAccessConversation(conversationId, userId) === true;
  } catch (e) {
    return false;
  }
}

/** Get recent authorized messages from conversation */
function getRecentMessages(conversationId, userId, limit = 5) {
  if (!storeInstance) return [];
  try {
    return storeInstance.listMessages(conversationId)
      .filter((m) => m.messageType !== 'system')
      .map((m) => ({
        id: m.id,
        text: m.text,
        userId: m.userId,
        messageType: m.messageType
      }))
      // Only other participants' messages provide useful context.
      .filter((m) => m.userId !== userId)
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
      .slice(0, limit);
  } catch (e) {
    return [];
  }
}

/**
 * Generate predictive typing suggestions.
 * @param {string} conversationId - The conversation ID
 * @param {string} draftText - Current message draft
 * @param {Object} options - Options { tone?: string, userId: string, model?: string }
 * @returns {Promise<Array<string>>} Up to 3 suggestions
 */
async function generatePredictiveSuggestions(conversationId, draftText, options = {}) {
  const tone = options.tone || 'auto';
  const userId = options.userId;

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
 * @param {Object} options - Options { tone?: string, userId: string, model?: string }
 * @returns {Promise<Array<string>>} 2-3 suggestions
 */
async function generateSmartReplies(conversationId, incomingMessageText, options = {}) {
  const tone = options.tone || 'auto';
  const userId = options.userId;

  if (!userId || !conversationId) {
    return [];
  }

  // Verify conversation membership
  if (!verifyConversationAccess(conversationId, userId)) {
    return [];
  }

  // Check cache - keyed by message content hash + conversation
  const cacheKey = `smart-replies:${userId}:${conversationId}:${hashText(incomingMessageText)}:${tone}`;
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
 * Stable, dependency-free hash used for cache keys.
 */
function hashText(text) {
  let hash = 0;
  const value = String(text || '');
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return String(hash);
}

/**
 * Health check - verify AI service is operational
 */
async function healthCheck() {
  if (!geminiService || typeof geminiService.getPredictiveSuggestions !== 'function') {
    return { status: 'uninitialized', aiAvailable: false };
  }
  return {
    status: 'ok',
    aiAvailable: geminiService.isAvailable() === true
  };
}

module.exports = {
  setStore,
  generatePredictiveSuggestions,
  generateSmartReplies,
  healthCheck,
  verifyConversationAccess
};
