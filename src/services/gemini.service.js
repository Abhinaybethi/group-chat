'use strict';

const { GoogleGenAI } = require('@google/genai');

/**
 * Default Gemini model.
 *
 * `gemini-2.0-flash`, `gemini-1.5-flash` and `gemini-2.5-flash*` have all been
 * retired for new API keys and now answer 404. The flash-lite tier is the only
 * family that still answers quickly enough for an interactive typing
 * suggestion (measured: ~1.0-1.4s versus 32-114s for the full flash models),
 * and it is the model Google's own retirement notices recommend.
 */
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

/** Upper bound for a single Gemini attempt before it is abandoned. */
const DEFAULT_REQUEST_TIMEOUT_MS = 5000;

/** How many attempts a single suggestion request may make. */
const DEFAULT_REQUEST_ATTEMPTS = 2;

/** Pause between two attempts. */
const RETRY_DELAY_MS = 1000;

/** How long a model-support result is cached. */
const MODEL_CHECK_TTL_MS = 10 * 60 * 1000;

let aiInstance = null;
let configuredModel = DEFAULT_MODEL;
let modelSupport = { model: null, supported: null, checkedAt: null, error: null };

/**
 * Resolve the configured request timeout in milliseconds.
 * This is the budget for a single attempt.
 * @returns {number}
 */
function requestTimeoutMs() {
  const configured = Number.parseInt(process.env.AI_REQUEST_TIMEOUT_MS, 10);
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_REQUEST_TIMEOUT_MS;
}

/**
 * Resolve how many attempts a single suggestion request may make.
 * @returns {number}
 */
function requestAttempts() {
  const configured = Number.parseInt(process.env.AI_REQUEST_ATTEMPTS, 10);
  return Number.isFinite(configured) && configured > 0 ? Math.min(configured, 3) : DEFAULT_REQUEST_ATTEMPTS;
}

/**
 * Initialize the Gemini AI client.
 * @param {string} apiKey - Google AI API key (from environment)
 * @param {string} model - Gemini model name (e.g. 'gemini-3.5-flash-lite')
 * @returns {Object} The initialized AI client instance
 */
function initializeAI(apiKey, model) {
  // The configured model always wins, even when the client was already built.
  configuredModel = model || DEFAULT_MODEL;
  if (!aiInstance) {
    if (!apiKey) {
      console.warn('[gemini] No API key provided - AI suggestions disabled');
      return null;
    }
    try {
      aiInstance = new GoogleGenAI({ apiKey });
      console.log('[gemini] AI client initialized with model: ' + configuredModel);
    } catch (error) {
      console.error('[gemini] Failed to initialize AI client:', error.message);
      aiInstance = null;
    }
  }
  return aiInstance;
}

/**
 * The Gemini model that requests are currently routed to.
 * @returns {string}
 */
function getModel() {
  return configuredModel;
}

/**
 * List the Gemini models the configured key can actually generate with.
 * Used to verify that the configured model is supported.
 *
 * The SDK exposes the generation methods as `supportedActions`; older
 * responses use `supportedGenerationMethods`. A model is only excluded when
 * the metadata is present and explicitly lacks `generateContent`.
 *
 * @returns {Promise<Array<string>>}
 */
async function listSupportedModels() {
  if (!aiInstance) return [];
  try {
    const pager = await aiInstance.models.list();
    const names = [];
    for await (const model of pager) {
      const name = String((model && model.name) || '').replace(/^models\//, '');
      if (!name) continue;
      const methods = model.supportedActions || model.supportedGenerationMethods;
      if (Array.isArray(methods) && methods.length > 0 && !methods.includes('generateContent')) continue;
      names.push(name);
    }
    return names.sort();
  } catch (error) {
    console.error('[gemini] Failed to list models:', error.message);
    return [];
  }
}

/**
 * Check whether a model id is supported by the configured key.
 * @param {string} model
 * @returns {Promise<boolean>}
 */
async function isModelSupported(model) {
  const target = model || configuredModel;
  const models = await listSupportedModels();
  if (models.length === 0) return false;
  return models.includes(target);
}

/**
 * Check whether the configured model is supported by the configured key.
 *
 * The answer is cached for ten minutes: listing the models costs an API call
 * and the supported set only changes when Google retires a model.
 *
 * @param {{force?: boolean}} [options]
 * @returns {Promise<{model: string, supported: boolean|null, checkedAt: number, error: string|null}>}
 */
async function getModelSupport(options = {}) {
  const now = Date.now();
  const fresh = modelSupport.checkedAt
    && modelSupport.model === configuredModel
    && now - modelSupport.checkedAt < MODEL_CHECK_TTL_MS;
  if (!options.force && fresh) return modelSupport;

  if (!aiInstance) {
    modelSupport = {
      model: configuredModel,
      supported: null,
      availableModelCount: null,
      checkedAt: now,
      error: 'NOT_CONFIGURED'
    };
    return modelSupport;
  }

  const models = await listSupportedModels();
  if (models.length === 0) {
    // The listing can fail on its own; a targeted lookup still answers the
    // question "may this key generate with this model?".
    try {
      const model = await aiInstance.models.get({ model: configuredModel });
      modelSupport = {
        model: configuredModel,
        supported: Boolean(model && model.name),
        availableModelCount: null,
        checkedAt: now,
        error: model && model.name ? null : 'MODEL_LOOKUP_FAILED'
      };
      return modelSupport;
    } catch (error) {
      modelSupport = {
        model: configuredModel,
        supported: false,
        availableModelCount: null,
        checkedAt: now,
        error: 'MODEL_LIST_UNAVAILABLE'
      };
      return modelSupport;
    }
  }
  modelSupport = {
    model: configuredModel,
    supported: models.includes(configuredModel),
    availableModelCount: models.length,
    checkedAt: now,
    error: null
  };
  return modelSupport;
}

/**
 * Report whether the Gemini client is configured and ready.
 * @returns {boolean}
 */
function isAvailable() {
  return aiInstance !== null;
}

/**
 * Shutdown the AI client and release resources.
 */
function shutdownAI() {
  if (aiInstance) console.log('[gemini] AI client shutdown');
  aiInstance = null;
  configuredModel = DEFAULT_MODEL;
  modelSupport = { model: null, supported: null, checkedAt: null, error: null };
}

/**
 * Characters that are never allowed in a suggestion or reply.
 *
 * Apostrophes and quotation marks are deliberately allowed: they are natural
 * in English ("I'll send it") and dropping them used to discard perfectly
 * good replies. The client renders every suggestion with `textContent`, so
 * there is no HTML interpretation path.
 */
const UNSAFE_CHARACTERS = /[<>&]/;

/** Minimum draft length (Phase 19H: AI consumption optimization). */
const MIN_DRAFT_LENGTH = 15;

/**
 * Normalize and filter the raw suggestions returned by Gemini.
 * @param {*} list - raw model output
 * @param {number} maxWords - maximum words per suggestion
 * @returns {Array<string>}
 */
function sanitizeSuggestions(list, maxWords = 6) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(s => typeof s === 'string' && s.trim().length > 0)
    .map(s => s.trim().replace(/^[,;:\-–—\s]+/, '').trim())
    .filter(s => s.length > 0)
    .filter(s => s.split(/\s+/).length <= maxWords)
    .filter(s => !UNSAFE_CHARACTERS.test(s))
    .filter(s => !s.toLowerCase().match(/script|html|delete|sql|execute/i))
    .slice(0, 3)
    .filter((s, i, arr) => arr.indexOf(s) === i);
}

/**
 * Normalize and filter the raw smart replies returned by Gemini.
 * @param {*} list - raw model output
 * @param {number} maxWords - maximum words per reply
 * @returns {Array<string>}
 */
function sanitizeReplies(list, maxWords = 15) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(r => typeof r === 'string' && r.trim().length > 0)
    .map(r => r.trim().replace(/^[,;:\-–—\s]+/, '').trim())
    .filter(r => r.length > 0)
    .filter(r => r.split(/\s+/).length <= maxWords)
    .filter(r => !UNSAFE_CHARACTERS.test(r))
    .filter(r => !r.toLowerCase().match(/script|html|delete|sql|execute|spam|phish/i))
    .slice(0, 3)
    .filter((r, i, arr) => arr.indexOf(r) === i);
}

/**
 * Decide whether an upstream failure is worth retrying.
 *
 * The Gemini API occasionally answers 429/503 or simply queues a request
 * past the client timeout while the model tier is under load. Those failures
 * are transient; a malformed request or a revoked key is not.
 * @param {Error} error
 * @returns {boolean}
 */
function isTransientError(error) {
  const message = String((error && error.message) || error || '').toLowerCase();
  if (!message) return false;
  return message.includes('aborted')
    || message.includes('timeout')
    || message.includes('timed out')
    || message.includes('429')
    || message.includes('500')
    || message.includes('502')
    || message.includes('503')
    || message.includes('504')
    || message.includes('unavailable')
    || message.includes('resource_exhausted')
    || message.includes('resource exhausted')
    || message.includes('overloaded')
    || message.includes('high demand');
}

/**
 * Pause helper used between two attempts.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Run a Gemini request with a hard timeout so a slow or hanging upstream can
 * never stall the chat application.
 * @param {Object} request - generateContent request payload
 * @param {number} timeoutMs
 * @returns {Promise<Object>}
 */
async function generateWithTimeout(request, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    request.config = request.config || {};
    request.config.abortSignal = controller.signal;
    return await aiInstance.models.generateContent(request);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run a Gemini request, retrying transient upstream failures.
 * @param {Object} request - generateContent request payload
 * @param {number} timeoutMs - budget for a single attempt
 * @param {number} [attempts]
 * @returns {Promise<Object>}
 */
async function generateWithRetry(request, timeoutMs, attempts = requestAttempts()) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await generateWithTimeout(request, timeoutMs);
    } catch (error) {
      lastError = error;
      if (attempt >= attempts || !isTransientError(error)) throw error;
      console.warn(
        '[gemini] Transient upstream failure (attempt ' + attempt + '/' + attempts + '): ' + error.message
      );
      await delay(RETRY_DELAY_MS);
    }
  }
  throw lastError;
}

/**
 * Generate predictive typing suggestions using Gemini.
 * @param {string} draftText - Current message draft text
 * @param {Array<string>} conversationContext - Recent messages for context
 * @param {string} tone - Tone preference: 'auto', 'casual', 'professional', 'friendly', 'emoji-friendly'
 * @param {Object} options - Additional options
 * @returns {Promise<Array<string>>} Array of up to 3 suggestions (max 6 words each)
 */
async function getPredictiveSuggestions(draftText, conversationContext, tone = 'auto', options = {}) {
  if (!aiInstance) {
    return [];
  }

  // Validate input
  if (!draftText || draftText.trim().length < MIN_DRAFT_LENGTH) {
    return [];
  }

  // Construct prompt based on tone and context
  const prompt = buildSuggestionPrompt(draftText, conversationContext, tone);

  try {
    const response = await generateWithRetry({
      model: options.model || configuredModel,
      contents: prompt,
      config: {
        temperature: 0.7,
        maxOutputTokens: 100,
        responseMimeType: 'application/json',
      }
    }, requestTimeoutMs());

    if (!response || !response.text) {
      return [];
    }

    // Parse structured JSON response
    let suggestions;
    try {
      suggestions = JSON.parse(response.text);
    } catch (e) {
      // Fallback: try to extract suggestions from text
      suggestions = extractSuggestionsFromText(response.text);
    }

    if (!Array.isArray(suggestions)) {
      return [];
    }

    // Validate and filter suggestions
    const validSuggestions = sanitizeSuggestions(suggestions, 6);

    return validSuggestions.length > 0 ? validSuggestions : [];

  } catch (error) {
    console.error('[gemini] Error generating predictive suggestions:', error.message);
    return [];
  }
}

/**
 * Generate smart replies using Gemini.
 * @param {string} incomingMessage - The latest incoming message text
 * @param {Array<string>} conversationContext - Recent messages for context
 * @param {string} tone - Tone preference
 * @param {Object} options - Additional options
 * @returns {Promise<Array<string>>} Array of 2-3 suggestions (max 15 words each)
 */
async function getSmartReplies(incomingMessage, conversationContext, tone = 'auto', options = {}) {
  if (!aiInstance) {
    return [];
  }

  if (!incomingMessage || incomingMessage.trim().length === 0) {
    return [];
  }

  // Construct prompt based on tone and context
  const prompt = buildSmartReplyPrompt(incomingMessage, conversationContext, tone);

  try {
    const response = await generateWithRetry({
      model: options.model || configuredModel,
      contents: prompt,
      config: {
        temperature: 0.5,
        maxOutputTokens: 120,
        responseMimeType: 'application/json',
      }
    }, requestTimeoutMs());

    if (!response || !response.text) {
      return [];
    }

    // Parse structured JSON response
    let replies;
    try {
      replies = JSON.parse(response.text);
    } catch (e) {
      replies = extractRepliesFromText(response.text);
    }

    if (!Array.isArray(replies)) {
      return [];
    }

    // Validate and filter replies
    const validReplies = sanitizeReplies(replies, 15);

    return validReplies.length > 0 ? validReplies : [];

  } catch (error) {
    console.error('[gemini] Error generating smart replies:', error.message);
    return [];
  }
}

/**
 * Normalize the conversation context into plain text lines for the prompt.
 * Accepts either raw strings or message objects.
 */
function contextToLines(conversationContext) {
  if (!Array.isArray(conversationContext)) return [];
  return conversationContext
    .map((entry) => {
      if (typeof entry === 'string') return entry;
      if (entry && typeof entry.text === 'string') return entry.text;
      return '';
    })
    .filter((line) => line.trim().length > 0)
    .map((line) => line.replace(/[<>"'&]/g, '').replace(/\\/g, ''));
}

/**
 * Build the predictive typing prompt for Gemini.
 */
function buildSuggestionPrompt(draftText, conversationContext, tone) {
  const toneModifiers = {
    auto: '',
    casual: 'Use casual, relaxed language',
    professional: 'Use professional, business-appropriate language',
    friendly: 'Use friendly, warm language',
    'emoji-friendly': 'Use friendly language with appropriate emojis',
  };

  const toneInstruction = toneModifiers[tone] || toneModifiers.auto;

  // Build context summary - only include last 3 messages, non-attachment text
  const contextSummary = contextToLines(conversationContext)
    .slice(-5)
    .join('\n');

  return `Suggest 3 next-word or phrase continuations (maximum 6 words each) for the following message draft.

Tone: ${toneInstruction}

Draft: "${draftText}"

Recent conversation context:
${contextSummary}

Requirements:
- Return exactly 3 suggestions as a JSON array of strings
- Each suggestion must be maximum 6 words
- Suggest continuations, not full sentences
- The suggestions must continue the draft's topic from the conversation context above
- Match the language and tone of the draft
- Avoid irrelevant, inappropriate, or dangerous content
- Return unique suggestions only

JSON array only, no surrounding text. Example: ["5 pm", "the office", "the cafe"]`;
}

/**
 * Build the smart replies prompt for Gemini.
 */
function buildSmartReplyPrompt(incomingMessage, conversationContext, tone) {
  const toneModifiers = {
    auto: 'Use natural, conversational tone',
    casual: 'Use casual, relaxed language',
    professional: 'Use professional, business-appropriate language',
    friendly: 'Use warm, friendly language',
    'emoji-friendly': 'Use warm language with appropriate emojis',
  };

  const toneInstruction = toneModifiers[tone] || toneModifiers.auto;

  // Build context summary
  const contextSummary = contextToLines(conversationContext)
    .slice(-5)
    .join('\n');

  return `Provide 3 short response alternatives (maximum 15 words each) for the following incoming message.

Tone: ${toneInstruction}

Incoming message: "${incomingMessage}"

Recent conversation context:
${contextSummary}

Requirements:
- Return exactly 3 replies as a JSON array of strings
- Each reply must be maximum 15 words
- Provide different reasonable intentions/intentions
- Keep replies concise and appropriate
- Answer the incoming message directly, using the conversation context above
- Return unique replies only

JSON array only, no surrounding text. Example: ["Yes, I'll be there.", "Running late, will join soon.", "Can we reschedule?"]`;
}

/**
 * Extract suggestions from plain text response (fallback).
 */
function extractSuggestionsFromText(text) {
  try {
    // Try to find JSON array in text
    const match = text.match(/\[.*\]/s);
    if (match) {
      const parsed = JSON.parse(match[0]);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {
    // Ignore
  }
  return [];
}

/**
 * Extract replies from plain text response (fallback).
 */
function extractRepliesFromText(text) {
  try {
    const match = text.match(/\[.*\]/s);
    if (match) {
      const parsed = JSON.parse(match[0]);
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (e) {
    // Ignore
  }
  return [];
}

module.exports = {
  buildSuggestionPrompt,
  buildSmartReplyPrompt,
  initializeAI,
  shutdownAI,
  isAvailable,
  getModel,
  listSupportedModels,
  isModelSupported,
  getModelSupport,
  getPredictiveSuggestions,
  getSmartReplies,
  sanitizeSuggestions,
  sanitizeReplies,
  isTransientError,
  DEFAULT_MODEL,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_REQUEST_ATTEMPTS,
};
