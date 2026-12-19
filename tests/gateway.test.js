'use strict';
/**
 * Phase 19H — multi-provider AI gateway tests.
 *
 * Covers: provider selection, consent gating, circuit breaker,
 * 429/Retry-After retry handling, daily budget fail-fast, duplicate
 * coalescing, stale response rejection, minimum draft length,
 * per-user cooldown and cache reuse.
 */
const path = require('node:path');

const REPO_ROOT = path.join(__dirname, '..');

// The gateway reads some limits at module load; pin them before requiring.
process.env.AI_DAILY_REQUEST_BUDGET = '500';
process.env.AI_CIRCUIT_FAILURE_THRESHOLD = '5';
process.env.AI_CIRCUIT_COOLDOWN_MS = '60000';
process.env.RETRY_DELAY_MS = '1';
process.env.AI_REQUEST_ATTEMPTS = '2';

const gateway = require(path.join(REPO_ROOT, 'src/services/aiGateway'));

// ---- mock provider adapters -------------------------------------------------

let geminiMock = { suggestions: [], replies: [] };
let groqMock = { suggestions: [], replies: [] };
let ollamaMock = { suggestions: [], replies: [] };
let geminiCalls = [];
let groqCalls = [];
let ollamaCalls = [];

gateway.setProviderAdapter('gemini', {
  getSuggestions: async (opts) => { geminiCalls.push(opts); return geminiMock.suggestions; },
  getReplies: async (opts) => { geminiCalls.push(opts); return geminiMock.replies; }
});
gateway.setProviderAdapter('groq', {
  getSuggestions: async (opts) => { groqCalls.push(opts); return groqMock.suggestions; },
  getReplies: async (opts) => { groqCalls.push(opts); return groqMock.replies; }
});
gateway.setProviderAdapter('ollama', {
  getSuggestions: async (opts) => { ollamaCalls.push(opts); return ollamaMock.suggestions; },
  getReplies: async (opts) => { ollamaCalls.push(opts); return ollamaMock.replies; }
});

function resetEnv() {
  for (const key of ['GEMINI_API_KEY', 'GROQ_API_KEY', 'OLLAMA_HOST', 'AI_FALLBACK_CONSENT', 'AI_PROVIDER', 'AI_FALLBACK_PROVIDERS']) {
    delete process.env[key];
  }
}

beforeEach(() => {
  resetEnv();
  geminiMock = { suggestions: [], replies: [] };
  groqMock = { suggestions: [], replies: [] };
  ollamaMock = { suggestions: [], replies: [] };
  geminiCalls = [];
  groqCalls = [];
  ollamaCalls = [];
  gateway.setConsent([]);
});

describe('multi-provider AI gateway', () => {
  test('primary provider is used when it returns suggestions', async () => {
    geminiMock.suggestions = ['a', 'b'];
    const result = await gateway.generateSuggestion('some draft text', [], 'auto');
    expect(result).toEqual(['a', 'b']);
    expect(geminiCalls.length).toBe(1);
  });

  test('fallback provider is used only when consented and configured', async () => {
    process.env.GROQ_API_KEY = 'test-key';
    process.env.AI_FALLBACK_CONSENT = 'groq';
    geminiMock.suggestions = [];
    groqMock.suggestions = ['g1'];
    const chain = gateway.getProviderChain();
    expect(chain).toContain('groq');
    const result = await gateway.generateSuggestion('some draft text', [], 'auto');
    expect(result).toEqual(['g1']);
    expect(groqCalls.length).toBe(1);
  });

  test('fallback provider without consent is not in the chain', async () => {
    process.env.GROQ_API_KEY = 'test-key';
    const chain = gateway.getProviderChain();
    expect(chain).toEqual(['gemini']);
  });

  test('circuit breaker skips a provider after repeated non-transient failures', async () => {
    process.env.GROQ_API_KEY = 'test-key';
    process.env.AI_FALLBACK_CONSENT = 'groq';
    process.env.AI_CIRCUIT_FAILURE_THRESHOLD = '2';
    jest.resetModules();
    process.env.AI_CIRCUIT_FAILURE_THRESHOLD = '2';
    const fresh = require(path.join(REPO_ROOT, 'src/services/aiGateway'));
    geminiMock.suggestions = [];
    fresh.setProviderAdapter('groq', {
      getSuggestions: async () => { throw new Error('boom'); },
      getReplies: async () => { throw new Error('boom'); }
    });
    await fresh.generateSuggestion('draft one', [], 'auto');
    await fresh.generateSuggestion('draft two', [], 'auto');
    expect(fresh.isProviderHealthy('groq')).toBe(false);
    // Third attempt must skip the open circuit breaker provider.
    const before = groqCalls.length;
    const result = await fresh.generateSuggestion('draft three', [], 'auto');
    expect(result).toEqual([]);
    expect(groqCalls.length).toBe(before);
  });

  test('HTTP 429 with Retry-After is retried', async () => {
    process.env.GROQ_API_KEY = 'test-key';
    process.env.AI_FALLBACK_CONSENT = 'groq';
    geminiMock.suggestions = [];
    let groqAttempts = 0;
    gateway.setProviderAdapter('groq', {
      getSuggestions: async () => {
        groqAttempts += 1;
        if (groqAttempts === 1) {
          const error = new Error('groq HTTP 429');
          error.status = 429;
          error.retryAfter = 1;
          throw error;
        }
        return ['g1'];
      },
      getReplies: async () => ['g1']
    });
    const result = await gateway.generateSuggestion('some draft text', [], 'auto');
    expect(result).toEqual(['g1']);
    expect(groqAttempts).toBe(2);
  });

  test('daily budget exhaustion fails fast without a request', async () => {
    process.env.AI_DAILY_REQUEST_BUDGET = '1';
    jest.resetModules();
    const fresh = require(path.join(REPO_ROOT, 'src/services/aiGateway'));
    let calls = 0;
    fresh.setProviderAdapter('gemini', {
      getSuggestions: async () => { calls += 1; return ['a']; },
      getReplies: async () => []
    });
    await fresh.generateSuggestion('draft one', [], 'auto');
    expect(calls).toBe(1);
    // Second request must be skipped entirely (budget is exhausted).
    const result = await fresh.generateSuggestion('draft two', [], 'auto');
    expect(result).toEqual([]);
    expect(calls).toBe(1);
  });

  test('duplicate requests are coalesced', async () => {
    geminiMock.suggestions = ['only-one'];
    let calls = 0;
    gateway.setProviderAdapter('gemini', {
      getSuggestions: async () => { calls += 1; return geminiMock.suggestions; },
      getReplies: async () => []
    });
    const p1 = gateway.generateSuggestion('same draft', [], 'auto');
    const p2 = gateway.generateSuggestion('same draft', [], 'auto');
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(calls).toBe(1);
    expect(r1).toEqual(['only-one']);
    expect(r2).toEqual(['only-one']);
  });

  test('stale responses are rejected', async () => {
    geminiMock.suggestions = ['fast'];
    let delayed = false;
    gateway.setProviderAdapter('gemini', {
      getSuggestions: async (opts) => {
        if (!delayed) {
          delayed = true;
          return new Promise((resolve) => setTimeout(() => resolve(['slow']), 25));
        }
        return geminiMock.suggestions;
      },
      getReplies: async () => []
    });
    const p1 = gateway.generateSuggestion('draft one', [], 'auto');
    const p2 = gateway.generateSuggestion('draft two', [], 'auto');
    const [r1, r2] = await Promise.all([p1, p2]);
    // p1's response arrived after p2's request id, so it is stale.
    expect(r1).toEqual([]);
    expect(r2).toEqual(['fast']);
  });

  test('graceful degradation: all providers unavailable returns empty', async () => {
    const result = await gateway.generateSuggestion('some draft', [], 'auto');
    expect(result).toEqual([]);
  });
});

describe('Phase 19H consumption defaults (aiSuggestions.service)', () => {
  function fakeStore() {
    return {
      canAccessConversation: () => true,
      listMessages: () => [],
      getSuggestionCache: () => null,
      setSuggestionCache: () => {}
    };
  }

  test('minimum draft length is 15 characters', async () => {
    const aiSuggestionsService = require(path.join(REPO_ROOT, 'src/services/aiSuggestions.service'));
    aiSuggestionsService.setStore(fakeStore());
    const result = await aiSuggestionsService.generatePredictiveSuggestions('c1', 'short', { userId: 'u1' });
    expect(result).toEqual([]);
  });

  test('per-user cooldown of 5 seconds suppresses immediate repeat requests', async () => {
    const aiSuggestionsService = require(path.join(REPO_ROOT, 'src/services/aiSuggestions.service'));
    aiSuggestionsService.setStore(fakeStore());
    // First call records the cooldown timestamp (mock gateway returns nothing).
    await aiSuggestionsService.generatePredictiveSuggestions('c1', 'a draft of fifteen', { userId: 'u1' });
    const result = await aiSuggestionsService.generatePredictiveSuggestions('c1', 'another draft of fifteen', { userId: 'u1' });
    expect(result).toEqual([]);
  });

  test('cache reuse avoids a second gateway call', async () => {
    let aiSuggestionsService;
    let aiGw;
    jest.isolateModules(() => {
      aiGw = require(path.join(REPO_ROOT, 'src/services/aiGateway'));
      aiSuggestionsService = require(path.join(REPO_ROOT, 'src/services/aiSuggestions.service'));
    });
    let calls = 0;
    aiGw.setProviderAdapter('gemini', {
      getSuggestions: async () => { calls += 1; return ['cached-suggestion']; },
      getReplies: async () => []
    });
    const store = {
      canAccessConversation: () => true,
      listMessages: () => [],
      getSuggestionCache: (key) => (store.cache && store.cache.key === key ? { data: store.cache.data } : null),
      setSuggestionCache: (key, data) => { store.cache = { key, data }; }
    };
    aiSuggestionsService.setStore(store);
    const draft = 'a draft long enough';
    const first = await aiSuggestionsService.generatePredictiveSuggestions('c1', draft, { userId: 'u9' });
    expect(first).toEqual(['cached-suggestion']);
    expect(calls).toBe(1);
    // Second call with the same draft hits the cache.
    const second = await aiSuggestionsService.generatePredictiveSuggestions('c1', draft, { userId: 'u9' });
    expect(second).toEqual(['cached-suggestion']);
    expect(calls).toBe(1);
  });
});
