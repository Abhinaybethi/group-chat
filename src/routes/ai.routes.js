'use strict';

const express = require('express');
const aiSuggestions = require('../services/aiSuggestions.service');
const { currentSession } = require('../auth/session');

/**
 * AI suggestion routes.
 *
 * The router is mounted at /api/ai. Every endpoint requires an authenticated
 * session (the same HttpOnly cookie used by the rest of Cove) and verifies
 * that the caller is a member of the conversation whose context is being sent
 * to Gemini. Nothing is forwarded to Google before that check succeeds.
 */
function createAiRouter(store) {
  const router = express.Router();

  // Bind the store used for membership checks and suggestion caching.
  aiSuggestions.setStore(store);

  // Per-user request budget for the AI endpoints. The counter is consulted
  // only after membership has been proven, so an outsider can never exhaust
  // a member's quota.
  const budget = new Map();
  const BUDGET_LIMIT = aiSuggestions.rateLimitPerMinute();
  const BUDGET_WINDOW_MS = 60 * 1000;

  // Global budget. The Gemini free tier allows 15 generateContent requests
  // per minute and model, so the application keeps itself below that ceiling
  // even when several members are typing at the same time.
  const GLOBAL_BUDGET_LIMIT = Math.min(BUDGET_LIMIT, 14);
  let globalBudget = { count: 0, until: Date.now() + BUDGET_WINDOW_MS };

  function consumeGlobalBudget() {
    const now = Date.now();
    if (now >= globalBudget.until) {
      globalBudget = { count: 0, until: now + BUDGET_WINDOW_MS };
    }
    if (globalBudget.count >= GLOBAL_BUDGET_LIMIT) return false;
    globalBudget.count += 1;
    return true;
  }

  function consumeBudget(userId) {
    const now = Date.now();
    if (budget.size > 5000) budget.clear();
    let record = budget.get(userId);
    if (record && now >= record.until) { budget.delete(userId); record = null; }
    if (record && record.count >= BUDGET_LIMIT) return false;
    budget.set(userId, { count: record ? record.count + 1 : 1, until: record ? record.until : now + BUDGET_WINDOW_MS });
    return true;
  }

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const session = currentSession(req, store);
    if (!session) {
      return res.status(401).json({ ok: false, code: 'UNAUTHENTICATED' });
    }
    req.chatUser = session.user;
    if (req.method === 'POST') {
      if (!req.is('application/json')) {
        return res.status(415).json({ ok: false, code: 'JSON_REQUIRED' });
      }
      if (req.headers['sec-fetch-site'] === 'cross-site'
        || (req.headers.origin && req.headers.origin !== req.protocol + '://' + req.get('host'))) {
        return res.status(403).json({ ok: false, code: 'ORIGIN_REJECTED' });
      }
    }
    next();
  });

  // POST /api/ai/predict - Predictive typing suggestions
  router.post('/predict', async (req, res) => {
    const { conversationId, draftText, tone } = req.body || {};

    if (typeof conversationId !== 'string' || !conversationId) {
      return res.status(400).json({
        ok: false,
        code: 'MISSING_CONVERSATION_ID',
        error: 'Conversation ID is required'
      });
    }

    // Verify conversation membership before any context leaves the server.
    if (!aiSuggestions.verifyConversationAccess(conversationId, req.chatUser.id)) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN',
        error: 'Access denied to this conversation'
      });
    }

    if (!consumeBudget(req.chatUser.id) || !consumeGlobalBudget()) {
      return res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Too many AI requests, please retry shortly'
      });
    }

    try {
      const suggestions = await aiSuggestions.generatePredictiveSuggestions(
        conversationId,
        typeof draftText === 'string' ? draftText : '',
        { tone, userId: req.chatUser.id }
      );

      return res.json({
        ok: true,
        suggestions,
        count: suggestions.length
      });
    } catch (error) {
      console.error('[ai] Predictive typing error:', error.message);
      return res.status(500).json({
        ok: false,
        code: 'INTERNAL_ERROR',
        error: 'Failed to generate suggestions'
      });
    }
  });

  // POST /api/ai/smart-replies - Smart replies generation
  router.post('/smart-replies', async (req, res) => {
    const { conversationId, incomingMessageText, tone } = req.body || {};

    if (typeof conversationId !== 'string' || !conversationId) {
      return res.status(400).json({
        ok: false,
        code: 'MISSING_CONVERSATION_ID',
        error: 'Conversation ID is required'
      });
    }

    if (!aiSuggestions.verifyConversationAccess(conversationId, req.chatUser.id)) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN',
        error: 'Access denied to this conversation'
      });
    }

    if (!consumeBudget(req.chatUser.id) || !consumeGlobalBudget()) {
      return res.status(429).json({
        ok: false,
        code: 'RATE_LIMITED',
        error: 'Too many AI requests, please retry shortly'
      });
    }

    try {
      const replies = await aiSuggestions.generateSmartReplies(
        conversationId,
        typeof incomingMessageText === 'string' ? incomingMessageText : '',
        { tone, userId: req.chatUser.id }
      );

      return res.json({
        ok: true,
        replies,
        count: replies.length
      });
    } catch (error) {
      console.error('[ai] Smart replies error:', error.message);
      return res.status(500).json({
        ok: false,
        code: 'INTERNAL_ERROR',
        error: 'Failed to generate smart replies'
      });
    }
  });

  // GET /api/ai/health - AI service health check
  router.get('/health', async (req, res) => {
    try {
      const health = await aiSuggestions.healthCheck();
      return res.json({
        ok: health.status === 'ok',
        status: health.status,
        aiAvailable: health.aiAvailable,
        enabled: health.enabled,
        model: health.model,
        modelSupported: health.modelSupported,
        modelCheckError: health.modelCheckError,
        availableModelCount: health.availableModelCount
      });
    } catch (error) {
      return res.status(500).json({
        ok: false,
        code: 'INTERNAL_ERROR',
        error: 'Health check failed'
      });
    }
  });

  // GET /api/ai/config - non-secret settings the browser needs.
  router.get('/config', (req, res) => {
    return res.json({ ok: true, config: aiSuggestions.clientConfig() });
  });

  return router;
}

module.exports = { createAiRouter };
