'use strict';

const { GoogleGenAI } = require('@google/genai');

let aiInstance = null;

/**
 * Initialize the Gemini AI client.
 * @param {string} apiKey - Google AI API key (from environment)
 * @param {string} model - Gemini model name (e.g. 'gemini-1.5-flash')
 * @returns {Object} The initialized AI client instance
 */
function initializeAI(apiKey, model) {
  if (!apiInstance) {
    if (!apiKey) {
      console.warn('[gemini] No API key provided - AI suggestions disabled');
      return null;
    }
    try {
      aiInstance = new GoogleGenAI({ apiKey });
      console.log('[gemini] AI client initialized with model: ' + model);
    } catch (error) {
      console.error('[gemini] Failed to initialize AI client:', error.message);
      aiInstance = null;
    }
  }
  return aiInstance;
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
  aiInstance = null;
  console.log('[gemini] AI client shutdown');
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
  if (!draftText || draftText.trim().length < 3) {
    return [];
  }

  // Construct prompt based on tone and context
  const prompt = buildSuggestionPrompt(draftText, conversationContext, tone);

  try {
    const response = await aiInstance.models.generateContent({
      model: options.model || 'gemini-1.5-flash',
      contents: prompt,
      config: {
        temperature: 0.7,
        maxOutputTokens: 100,
        responseMimeType: 'application/json',
      },
    });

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
    const validSuggestions = suggestions
      .filter(s => typeof s === 'string' && s.trim().length > 0)
      .map(s => s.trim())
      .filter(s => s.split(' ').length <= 6)  // Max 6 words
      .filter(s => !s.match(/[<>"'&]/))  // Avoid HTML/script chars
      .filter(s => !s.toLowerCase().match(/script|html|delete|sql|execute/i))  // Avoid dangerous content
      .slice(0, 3)  // Max 3 suggestions
      .filter((s, i, arr) => arr.indexOf(s) === i);  // Deduplicate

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
    const response = await aiInstance.models.generateContent({
      model: options.model || 'gemini-1.5-flash',
      contents: prompt,
      config: {
        temperature: 0.5,
        maxOutputTokens: 120,
        responseMimeType: 'application/json',
      },
    });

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
    const validReplies = replies
      .filter(r => typeof r === 'string' && r.trim().length > 0)
      .map(r => r.trim())
      .filter(r => r.split(' ').length <= 15)  // Max 15 words
      .filter(r => !r.match(/[<>"'&]/))  // Avoid HTML/script chars
      .filter(r => !r.toLowerCase().match(/script|html|delete|sql|execute|spam|phish/i))
      .slice(0, 3)  // Max 3 replies
      .filter((r, i, arr) => arr.indexOf(r) === i);  // Deduplicate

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
    .slice(-3)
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
    .slice(-3)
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
  initializeAI,
  shutdownAI,
  isAvailable,
  getPredictiveSuggestions,
  getSmartReplies,
};