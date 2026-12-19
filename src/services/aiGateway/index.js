'use strict';

const geminiService = require('../gemini.service');
const geminiProvider = require('./providers/gemini');
const groqProvider = require('./providers/groq');
const ollamaProvider = require('./providers/ollama');

/**
 * Multi-provider AI gateway (Phase 19H).
 *
 * Gemini is the primary provider; Groq and Ollama are optional fallbacks.
 * The existing AI API contracts (suggestion/reply arrays) are unchanged:
 * every provider adapter exposes getSuggestions/getReplies and returns an
 * array of strings (or an empty array on failure).
 *
 * Reliability features:
 * - provider selection via AI_PROVIDER / AI_FALLBACK_PROVIDERS
 * - explicit consent required for fallback providers
 * - circuit breaker per provider (consecutive failure threshold)
 * - bounded retries with Retry-After / Retry-After style handling
 * - per-provider and global daily request budgets (fail fast, no retries
 *   once a budget is exhausted)
 * - duplicate request coalescing
 * - stale response rejection (only the newest request's response is used)
 */

// ---------------------------------------------------------------- config

function envInt(name, fallback) {
  const value = Number.parseInt(process.env[name], 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function envBool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw === '') return fallback;
  return !/^(0|false|no|off|disabled)$/i.test(String(raw).trim());
}

function envList(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || raw.trim() === '') {
    return String(fallback || '').split(',').map((s) => s.trim()).filter(Boolean);
  }
  return String(raw).split(',').map((s) => s.trim()).filter(Boolean);
}

function providerConfigured(name) {
  if (name === 'gemini') return Boolean(process.env.GEMINI_API_KEY);
  if (name === 'groq') return Boolean(process.env.GROQ_API_KEY);
  if (name === 'ollama') return Boolean(process.env.OLLAMA_HOST);
  return false;
}

// ---------------------------------------------------------------- consent

const consentSet = new Set();

function setConsent(list) {
  (list || []).forEach((name) => consentSet.add(name));
}

function grantConsent(name) {
  if (name) consentSet.add(name);
}

function isConsentGiven(name) {
  if (consentSet.has(name)) return true;
  return envList('AI_FALLBACK_CONSENT').includes(name);
}

// ---------------------------------------------------------------- provider registry

const adapters = {
  gemini: geminiProvider,
  groq: groqProvider,
  ollama: ollamaProvider
};

function setProviderAdapter(name, impl) {
  if (!name || !impl) return;
  adapters[name] = impl;
}

// ---------------------------------------------------------------- provider chain

function getProviderChain() {
  const primary = process.env.AI_PROVIDER || 'gemini';
  const fallbacks = envList('AI_FALLBACK_PROVIDERS', 'groq,ollama');
  const chain = [primary];
  for (const name of fallbacks) {
    if (name === primary) continue;
    if (providerConfigured(name) && isConsentGiven(name)) chain.push(name);
  }
  return chain;
}

// ---------------------------------------------------------------- circuit breaker

const CIRCUIT_FAILURE_THRESHOLD = envInt('AI_CIRCUIT_FAILURE_THRESHOLD', 5);
const CIRCUIT_COOLDOWN_MS = envInt('AI_CIRCUIT_COOLDOWN_MS', 60000);

const circuitState = {};

function isProviderHealthy(name) {
  const state = circuitState[name];
  if (!state || !state.openedUntil) return true;
  if (Date.now() >= state.openedUntil) {
    state.openedUntil = null;
    state.failures = 0;
  }
  return !state.openedUntil;
}

function recordProviderResult(name, ok) {
  if (!circuitState[name]) circuitState[name] = { failures: 0, openedUntil: null };
  if (ok) {
    circuitState[name].failures = 0;
    circuitState[name].openedUntil = null;
  } else {
    circuitState[name].failures += 1;
    if (circuitState[name].failures >= CIRCUIT_FAILURE_THRESHOLD) {
      circuitState[name].openedUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
    }
  }
}

// ---------------------------------------------------------------- budgets

const globalDailyBudget = envInt('AI_DAILY_REQUEST_BUDGET', 500);
const usageByProvider = {};
let globalUsage = 0;

function providerDailyBudget(name) {
  const configured = envInt('AI_DAILY_BUDGET_' + name, 0);
  if (configured > 0) return configured;
  return globalDailyBudget;
}

function canUseProvider(name) {
  if (!isProviderHealthy(name)) return false;
  if ((usageByProvider[name] || 0) >= providerDailyBudget(name)) return false;
  if (globalUsage >= globalDailyBudget) return false;
  return true;
}

function recordUsage(name) {
  usageByProvider[name] = (usageByProvider[name] || 0) + 1;
  globalUsage += 1;
}

function budgetInfo() {
  return {
    global: { used: globalUsage, limit: globalDailyBudget },
    providers: Object.keys(usageByProvider).reduce((acc, name) => {
      acc[name] = { used: usageByProvider[name], limit: providerDailyBudget(name) };
      return acc;
    }, {})
  };
}

// ---------------------------------------------------------------- coalescing + stale rejection

let requestSeq = 0;
let latestRequestId = 0;
const inFlight = new Map();

function hashText(text) {
  let hash = 0;
  const value = String(text || '');
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return String(hash);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class GatewayError extends Error {
  constructor(code, provider) {
    super(code + ' for provider ' + provider);
    this.code = code;
    this.provider = provider;
  }
}

function isTransientProviderError(error) {
  if (!error) return false;
  if (error.status && (error.status === 429 || error.status === 503 || error.status === 504)) return true;
  return geminiService.isTransientError(String((error && error.message) || ''));
}

async function withRetry(fn) {
  const attempts = Math.min(Math.max(envInt('AI_REQUEST_ATTEMPTS', 2), 1), 3);
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (!isTransientProviderError(error) || attempt >= attempts) throw error;
      let delay = envInt('RETRY_DELAY_MS', 1000);
      if (error && error.retryAfter != null) delay = Math.min(error.retryAfter, 30000);
      await sleep(delay);
    }
  }
  throw lastError;
}

/**
 * Execute a provider request with budget/circuit checks, duplicate
 * coalescing and stale-response rejection.
 *
 * @param {string} providerName
 * @param {string} coalesceKey
 * @param {Function} fn - async () => result
 */
async function executeWithProvider(providerName, coalesceKey, fn) {
  if (!isProviderHealthy(providerName)) throw new GatewayError('circuit_open', providerName);
  if (!canUseProvider(providerName)) throw new GatewayError('budget_exhausted', providerName);
  const key = providerName + ':' + coalesceKey;
  if (inFlight.has(key)) return inFlight.get(key);
  const requestId = ++requestSeq;
  if (requestId > latestRequestId) latestRequestId = requestId;
  const promise = (async () => {
    try {
      const result = await withRetry(fn);
      if (requestId !== latestRequestId) return undefined; // stale
      return result;
    } catch (error) {
      if (requestId !== latestRequestId) return undefined; // stale
      throw error;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, promise);
  return promise;
}

// ---------------------------------------------------------------- public API

function isEconomicalMode() {
  return envBool('AI_ECONOMICAL_MODE', false);
}

/**
 * Generate predictive suggestions using the provider chain.
 * Falls back to the next provider when one fails or is unavailable.
 * @param {string} draftText
 * @param {Array} conversationContext
 * @param {string} tone
 * @param {Object} options - { userId?, model? }
 * @returns {Promise<Array<string>>}
 */
async function generateSuggestion(draftText, conversationContext, tone, options) {
  const chain = getProviderChain();
  for (const name of chain) {
    const adapter = adapters[name];
    if (!adapter || typeof adapter.getSuggestions !== 'function') continue;
    const coalesceKey = 'sugg:' + hashText(draftText) + ':' + hashText((conversationContext || []).join('|')) + ':' + (tone || '');
    try {
      const result = await executeWithProvider(name, coalesceKey, () => adapter.getSuggestions({
        draftText,
        context: conversationContext || [],
        tone: tone || 'auto',
        options: options || {}
      }));
      if (Array.isArray(result) && result.length > 0) {
        recordUsage(name);
        recordProviderResult(name, true);
        return result;
      }
    } catch (error) {
      recordProviderResult(name, false);
    }
  }
  return [];
}

/**
 * Generate smart replies using the provider chain.
 * @param {string} message
 * @param {Array} conversationContext
 * @param {string} tone
 * @param {Object} options
 */
async function generateReply(message, conversationContext, tone, options) {
  const chain = getProviderChain();
  for (const name of chain) {
    const adapter = adapters[name];
    if (!adapter || typeof adapter.getReplies !== 'function') continue;
    const coalesceKey = 'reply:' + hashText(message) + ':' + hashText((conversationContext || []).join('|')) + ':' + (tone || '');
    try {
      const result = await executeWithProvider(name, coalesceKey, () => adapter.getReplies({
        message,
        context: conversationContext || [],
        tone: tone || 'auto',
        options: options || {}
      }));
      if (Array.isArray(result) && result.length > 0) {
        recordUsage(name);
        recordProviderResult(name, true);
        return result;
      }
    } catch (error) {
      recordProviderResult(name, false);
    }
  }
  return [];
}

function getAdapters() {
  return adapters;
}

module.exports = {
  setProviderAdapter,
  setConsent,
  grantConsent,
  isConsentGiven,
  getProviderChain,
  isProviderHealthy,
  recordProviderResult,
  canUseProvider,
  budgetInfo,
  generateSuggestion,
  generateReply,
  isEconomicalMode,
  hashText
};
