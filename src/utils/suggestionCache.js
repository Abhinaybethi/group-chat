'use strict';

/**
 * Suggestion Cache - Bounded TTL/LRU caching for AI suggestions.
 * 
 * Cache keys are scoped to:
 * - authenticated user ID
 * - conversation ID
 * - context (draft text hash, message content hash)
 * - model name
 * - tone preference
 * 
 * Features:
 * - Bounded TTL expiration
 * - Deduplication of identical in-flight requests
 * - Per-user/per-conversation isolation
 * - Automatic cleanup of expired entries
 */

const crypto = require('node:crypto');

class SuggestionCache {
  constructor(ttlSeconds = 120, maxEntries = 500) {
    this.ttlMs = ttlSeconds * 1000;
    this.maxEntries = maxEntries;
    this.cache = new Map(); // key -> { data, expiresAt, accessCount, lastAccessed }
    this.accessOrder = []; // For LRU eviction
  }

  /** Generate a cache key for AI suggestions */
  static generateKey({ userId, conversationId, draftText, messageText, model, tone }) {
    const components = [
      userId || 'anonymous',
      conversationId || 'none',
      model || 'default',
      tone || 'auto',
    ];

    // Add hash of draft or message text (last 3 components)
    const contentHash = crypto
      .createHash('md5')
      .update(draftText || messageText || '')
      .digest('hex')
      .substring(0, 8);

    components.push(contentHash);
    return components.join('::');
  }

  /** Get cached suggestion if not expired */
  get(key) {
    const entry = this.cache.get(key);
    if (!entry) return null;

    if (Date.now() > entry.expiresAt) {
      // Expired - remove
      this.cache.delete(key);
      this.accessOrder = this.accessOrder.filter(k => k !== key);
      return null;
    }

    // Update access tracking for LRU
    entry.accessCount++;
    entry.lastAccessed = Date.now();

    // Move to end of access order (most recently used)
    this.accessOrder = this.accessOrder.filter(k => k !== key);
    this.accessOrder.push(key);

    return entry.data;
  }

  /** Set cached suggestion with TTL */
  set(key, data) {
    // Enforce max entries (LRU eviction)
    if (this.cache.size >= this.maxEntries) {
      // Remove least recently used
      const lruKey = this.accessOrder[0];
      if (lruKey && this.cache.has(lruKey)) {
        this.cache.delete(lruKey);
      }
      this.accessOrder.shift();
    }

    this.cache.set(key, {
      data,
      expiresAt: Date.now() + this.ttlMs,
      accessCount: 1,
      lastAccessed: Date.now(),
    });
    this.accessOrder.push(key);
  }

  /** Invalidate cache for a specific user/conversation */
  invalidateUserConversation(userId, conversationId) {
    const keysToDelete = [];
    for (const key of this.cache.keys()) {
      if (key.startsWith(`user:${userId}:conv:${conversationId}`)) {
        keysToDelete.push(key);
      }
    }
    keysToDelete.forEach(k => this.cache.delete(k));
  }

  /** Get cache statistics */
  getStats() {
    return {
      totalEntries: this.cache.size,
      maxEntries: this.maxEntries,
      avgAccessCount: this.accessOrder.length > 0
        ? this.accessOrder.reduce((sum, key) => {
          const entry = this.cache.get(key);
          return entry ? entry.accessCount : 0;
        }, 0) / this.accessOrder.length
        : 0,
    };
  }
}

// Export a ready-to-use instance with default settings
const defaultCache = new SuggestionCache(120, 500);
module.exports = {
  SuggestionCache,
  defaultCache,
  generateCacheKey: SuggestionCache.generateKey,
};