'use strict';

const geminiService = require('./gemini.service');
const aiGateway = require('./aiGateway');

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

/**
 * Read a positive integer environment variable with a fallback.
 * @param {string} name
 * @param {number} fallback
 * @returns {number}
 */
function readInt(name, fallback) {
  const value = Number.parseInt(process.env[name], 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/**
 * Master switch for AI suggestions. Enabled unless explicitly turned off.
 * @returns {boolean}
 */
function isEnabled() {
  const raw = process.env.AI_SUGGESTIONS_ENABLED;
  if (raw === undefined || raw === null || raw === '') return true;
  return !/^(0|false|no|off|disabled)$/i.test(String(raw).trim());
}

/**
 * How many recent messages are sent to Gemini as context.
 * @returns {number}
 */
function contextLimit() {
  return readInt('AI_CONTEXT_LIMIT', 5);
}

/**
 * How long a generated suggestion stays cached.
 * @returns {number}
 */
function cacheTtlSeconds() {
  return readInt('AI_CACHE_TTL_SECONDS', 120);
}

/**
 * Debounce window the browser uses before asking for typing suggestions.
 * @returns {number}
 */
function debounceMs() {
  // Phase 19H: default predictive typing debounce is 1200 ms.
  return readInt('AI_DEBOUNCE_MS', 1200);
}

/**
 * Maximum AI requests allowed per user per minute.
 *
 * The Gemini free tier allows 15 generateContent requests per minute and
 * model, so the default stays below that ceiling. A paid tier can raise it.
 * @returns {number}
 */
function rateLimitPerMinute() {
  return readInt('AI_RATE_LIMIT_PER_MINUTE', 12);
}

/** Minimum draft length (Phase 19H). */
function minDraftLength() {
  return readInt('AI_MIN_DRAFT_LENGTH', 15);
}

/** Per-user cooldown between AI requests (Phase 19H default: 5 seconds). */
function userCooldownMs() {
  return readInt('AI_USER_COOLDOWN_MS', 5000);
}

const lastRequestAt = {};

function withinUserCooldown(userId) {
  const last = lastRequestAt[userId] || 0;
  return Date.now() - last < userCooldownMs();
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
function setCachedSuggestion(key, data, ttlSeconds = cacheTtlSeconds()) {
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
function getRecentMessages(conversationId, userId, limit = contextLimit()) {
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

  if (!isEnabled()) {
    return [];
  }

  // Verify conversation membership
  if (!verifyConversationAccess(conversationId, userId)) {
    return [];
  }

  // Phase 19H: minimum draft length is 15 characters.
  if (!draftText || draftText.trim().length < minDraftLength()) {
    return [];
  }

  // Check cache first
  const cacheKey = `prediction:${userId}:${conversationId}:${draftText}:${tone}`;
  const cached = getCachedSuggestion(cacheKey);
  if (cached) {
    return cached;
  }

  // Get recent conversation context (authorized messages only)
  const context = getRecentMessages(conversationId, userId, contextLimit());

  // Phase 19H: per-user cooldown of 5 seconds (cache hits are not
  // rate-limited).
  if (withinUserCooldown(userId)) {
    return [];
  }

  // Route through the multi-provider gateway (Gemini primary, consented
  // fallbacks such as Groq/Ollama).
  const suggestions = await aiGateway.generateSuggestion(
    draftText,
    context,
    tone,
    options
  );
  if (suggestions.length > 0) {
    lastRequestAt[userId] = Date.now();
  }

  // Cache the result
  if (suggestions.length > 0) {
    setCachedSuggestion(cacheKey, suggestions, cacheTtlSeconds());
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

  if (!isEnabled()) {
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

  // Phase 19H: use the configured context limit (default 5).
  const context = getRecentMessages(conversationId, userId, contextLimit());

  // Phase 19H: per-user cooldown of 5 seconds (cache hits are not
  // rate-limited).
  if (withinUserCooldown(userId)) {
    return [];
  }

  // Route through the multi-provider gateway.
  const replies = await aiGateway.generateReply(
    incomingMessageText,
    context,
    tone,
    options
  );
  if (replies.length > 0) {
    lastRequestAt[userId] = Date.now();
  }

  // Cache the result (per-message)
  if (replies.length > 0) {
    setCachedSuggestion(cacheKey, replies, cacheTtlSeconds());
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
    return { status: 'uninitialized', aiAvailable: false, enabled: isEnabled(), model: null };
  }
  const enabled = isEnabled();
  const configured = geminiService.isAvailable() === true;
  let status = 'unavailable';
  if (!enabled) status = 'disabled';
  else if (configured) status = 'ok';
  // The model-support answer is cached by the Gemini service, so this only
  // costs one API call every ten minutes.
  const support = await geminiService.getModelSupport();
  return {
    status,
    aiAvailable: enabled && configured,
    enabled,
    configured,
    model: geminiService.getModel(),
    modelSupported: support.supported,
    modelCheckError: support.error,
    availableModelCount: support.availableModelCount
  };
}

/**
 * Non-secret client configuration for the chat UI.
 */
function clientConfig() {
  return {
    enabled: isEnabled(),
    debounceMs: debounceMs(),
    model: geminiService.getModel(),
    aiAvailable: isEnabled() && geminiService.isAvailable() === true,
    economicalMode: aiGateway.isEconomicalMode()
  };
}

module.exports = {
  setStore,
  generatePredictiveSuggestions,
  generateSmartReplies,
  healthCheck,
  clientConfig,
  verifyConversationAccess,
  isEnabled,
  rateLimitPerMinute
};
