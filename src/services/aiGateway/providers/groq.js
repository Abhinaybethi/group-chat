'use strict';

const geminiService = require('../../gemini.service');

function parseJsonArray(text) {
  if (typeof text !== 'string') return [];
  const match = text.match(/\[.*\]/s);
  if (!match) return [];
  try {
    const parsed = JSON.parse(match[0]);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function errorWithStatus(status, message, retryAfter) {
  const error = new Error(message || ('groq HTTP ' + status));
  if (status) error.status = status;
  if (retryAfter != null) error.retryAfter = retryAfter;
  return error;
}

async function complete({ model, prompt, temperature = 0.7, maxTokens = 100 }) {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) throw new Error('GROQ_API_KEY is not configured');
  let response;
  try {
    response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: prompt }],
        temperature,
        max_tokens: maxTokens
      })
    });
  } catch (error) {
    throw errorWithStatus(0, 'groq request failed: ' + error.message);
  }
  if (response.status === 429 || response.status === 503 || response.status === 504) {
    let retryAfter = null;
    const header = response.headers && response.headers.get ? response.headers.get('retry-after') : null;
    if (header) {
      const parsed = Number.parseInt(header, 10);
      if (Number.isFinite(parsed)) retryAfter = parsed;
    }
    throw errorWithStatus(response.status, 'groq HTTP ' + response.status, retryAfter || 60);
  }
  if (!response.ok) {
    throw errorWithStatus(response.status, 'groq HTTP ' + response.status);
  }
  const data = await response.json();
  const text = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('groq returned an empty response');
  }
  return text;
}

async function getModel() {
  return process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
}

async function getSuggestions(opts) {
  const prompt = geminiService.buildSuggestionPrompt(opts.draftText, opts.context, opts.tone);
  const text = await complete({ model: await getModel(), prompt, temperature: 0.7, maxTokens: 100 });
  return parseJsonArray(text);
}

async function getReplies(opts) {
  const prompt = geminiService.buildSmartReplyPrompt(opts.message, opts.context, opts.tone);
  const text = await complete({ model: await getModel(), prompt, temperature: 0.5, maxTokens: 120 });
  return parseJsonArray(text);
}

module.exports = { getSuggestions, getReplies };
