'use strict';

const geminiService = require('../../gemini.service');

/**
 * Gemini provider adapter.
 *
 * Reuses the existing Gemini implementation (prompt building, request
 * construction, retry and sanitization) so the gateway only adds provider
 * selection, fallback, circuit breaking and budgeting on top.
 */
async function getSuggestions(opts) {
  return geminiService.getPredictiveSuggestions(
    opts.draftText,
    opts.context,
    opts.tone,
    opts.options || {}
  );
}

async function getReplies(opts) {
  return geminiService.getSmartReplies(
    opts.message,
    opts.context,
    opts.tone,
    opts.options || {}
  );
}

module.exports = { getSuggestions, getReplies };
