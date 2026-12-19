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

function errorWithStatus(status, message) {
  const error = new Error(message || ('ollama HTTP ' + status));
  if (status) error.status = status;
  return error;
}

async function complete({ model, prompt }) {
  const host = process.env.OLLAMA_HOST;
  if (!host) throw new Error('OLLAMA_HOST is not configured');
  let response;
  try {
    response = await fetch(host.replace(/\/$/, '') + '/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: false })
    });
  } catch (error) {
    throw errorWithStatus(0, 'ollama request failed: ' + error.message);
  }
  if (response.status >= 500) {
    throw errorWithStatus(response.status, 'ollama HTTP ' + response.status);
  }
  if (!response.ok) {
    throw errorWithStatus(response.status, 'ollama HTTP ' + response.status);
  }
  const data = await response.json();
  const text = data && data.response;
  if (typeof text !== 'string' || text.length === 0) {
    throw new Error('ollama returned an empty response');
  }
  return text;
}

async function getModel() {
  return process.env.OLLAMA_MODEL || 'llama3';
}

async function getSuggestions(opts) {
  const prompt = geminiService.buildSuggestionPrompt(opts.draftText, opts.context, opts.tone);
  const text = await complete({ model: await getModel(), prompt });
  return parseJsonArray(text);
}

async function getReplies(opts) {
  const prompt = geminiService.buildSmartReplyPrompt(opts.message, opts.context, opts.tone);
  const text = await complete({ model: await getModel(), prompt });
  return parseJsonArray(text);
}

module.exports = { getSuggestions, getReplies };
