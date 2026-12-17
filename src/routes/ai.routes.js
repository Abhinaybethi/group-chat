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
        aiAvailable: health.aiAvailable
      });
    } catch (error) {
      return res.status(500).json({
        ok: false,
        code: 'INTERNAL_ERROR',
        error: 'Health check failed'
      });
    }
  });

  return router;
}

module.exports = { createAiRouter };
