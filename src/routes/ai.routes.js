'use strict';

const express = require('express');
const router = express.Router();
const aiSuggestions = require('../services/aiSuggestions.service');
const Store = require('../db/store');

// Initialize store for membership checks
const store = Store;

// Middleware: verify conversation membership
function verifyConversationMiddleware(conversationId) {
  return async (req, res, next) => {
    try {
      const hasAccess = aiSuggestions.verifyConversationAccess(
        conversationId,
        req.chatUser ? req.chatUser.id : null
      );

      if (!hasAccess) {
        return res.status(403).json({
          ok: false,
          code: 'FORBIDDEN',
          error: 'Access denied to this conversation',
        });
      }
      next();
    } catch (error) {
      console.error('[ai] Membership check error:', error.message);
      return res.status(500).json({
        ok: false,
        code: 'INTERNAL_ERROR',
        error: 'Failed to verify conversation access',
      });
    }
  };
}

// POST /api/ai/predict - Predictive typing suggestions
router.post('/predict', async (req, res) => {
  try {
    const { conversationId } = req.params;
    const { draftText, tone } = req.body || {};

    if (!conversationId) {
      return res.status(400).json({
        ok: false,
        code: 'MISSING_CONVERSATION_ID',
        error: 'Conversation ID is required',
      });
    }

    // Verify conversation membership
    const hasAccess = aiSuggestions.verifyConversationAccess(
      conversationId,
      req.chatUser ? req.chatUser.id : null
    );

    if (!hasAccess) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN',
        error: 'Access denied to this conversation',
      });
    }

    // Generate predictive suggestions
    const suggestions = await aiSuggestions.generatePredictiveSuggestions(
      conversationId,
      draftText || '',
      { tone }
    );

    return res.json({
      ok: true,
      suggestions,
      count: suggestions.length,
    });
  } catch (error) {
    console.error('[ai] Predictive typing error:', error.message);
    return res.status(500).json({
      ok: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed to generate suggestions',
    });
  }
});

// POST /api/ai/smart-replies - Smart replies generation
router.post('/smart-replies', async (req, res) => {
  try {
    const { conversationId } = req.params;
    const { incomingMessageText, tone } = req.body || {};

    if (!conversationId) {
      return res.status(400).json({
        ok: false,
        code: 'MISSING_CONVERSATION_ID',
        error: 'Conversation ID is required',
      });
    }

    // Verify conversation membership
    const hasAccess = aiSuggestions.verifyConversationAccess(
      conversationId,
      req.chatUser ? req.chatUser.id : null
    );

    if (!hasAccess) {
      return res.status(403).json({
        ok: false,
        code: 'FORBIDDEN',
        error: 'Access denied to this conversation',
      });
    }

    // Generate smart replies
    const replies = await aiSuggestions.generateSmartReplies(
      conversationId,
      incomingMessageText || '',
      { tone }
    );

    return res.json({
      ok: true,
      replies,
      count: replies.length,
    });
  } catch (error) {
    console.error('[ai] Smart replies error:', error.message);
    return res.status(500).json({
      ok: false,
      code: 'INTERNAL_ERROR',
      error: 'Failed to generate smart replies',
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
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      code: 'INTERNAL_ERROR',
      error: 'Health check failed',
    });
  }
});

module.exports = router;