'use strict';
/**
 * Verifies real generation against every candidate Gemini model, in parallel.
 * Never prints the API key.
 */
const fs = require('node:fs');
const { GoogleGenAI } = require('@google/genai');

const source = process.argv[2] || '.env';
const txt = fs.readFileSync(source, 'utf8');
const key = (txt.match(/^\s*GEMINI_API_KEY\s*=\s*(.+)$/m) || [])[1].trim().replace(/^["']|["']$/g, '');
const candidates = (process.argv[3] || '').split(',').filter(Boolean);
const think = process.argv[4] === 'think';

const ai = new GoogleGenAI({ apiKey: key });

(async () => {
  const results = await Promise.all(candidates.map(async (model) => {
    const t0 = Date.now();
    try {
      const config = { temperature: 0, maxOutputTokens: 2048 };
      if (think) config.thinkingConfig = { thinkingBudget: 0 };
      const res = await ai.models.generateContent({
        model,
        contents: 'Reply with exactly: PING_OK',
        config
      });
      const text = (res && res.text) || '';
      return { model, ok: true, latency_ms: Date.now() - t0, text: String(text).trim().slice(0, 60) };
    } catch (e) {
      return { model, ok: false, latency_ms: Date.now() - t0, error: String(e.message || e).replace(/\s+/g, ' ').slice(0, 150) };
    }
  }));
  results.sort((a, b) => a.latency_ms - b.latency_ms);
  for (const r of results) console.log(JSON.stringify(r));
})();
