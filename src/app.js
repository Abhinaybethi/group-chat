'use strict';
const path = require('node:path');
const express = require('express');
const securityHeaders = require('./middleware/security');
const { notFound, errorHandler } = require('./middleware/errors');
const pageRoutes = require('./routes/pages.routes');
const { createAuthRouter } = require('./routes/auth.routes');
const { createStore } = require('./db/store');
const {createChatRouter}=require('./routes/chat.routes');
const { createAiRouter } = require('./routes/ai.routes');
const geminiService = require('./services/gemini.service');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createApp(options = {}) {
  const app = express();
  const store = options.store || createStore(options.databasePath || process.env.DATABASE_PATH);
  app.locals.store = store;
  app.disable('x-powered-by');

  // Reverse proxy: trust only loopback by default when explicitly enabled.
  // This keeps req.ip / req.protocol / secure cookies correct behind local Nginx
  // without trusting spoofed X-Forwarded-* headers from the public internet.
  const trustProxy = process.env.TRUST_PROXY;
  if (trustProxy === 'loopback' || trustProxy === 'true' || trustProxy === '1') {
    app.set('trust proxy', 'loopback');
  } else if (trustProxy === 'false' || trustProxy === '0' || !trustProxy) {
    app.set('trust proxy', false);
  } else {
    // Allow an explicit express-compatible value only when operator-configured.
    app.set('trust proxy', trustProxy);
  }

  app.use(securityHeaders);
  app.use(express.json({ limit: '16kb' }));
  app.get('/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      status: 'ok', service: 'group-chat-app', phase: 2,
      releasePhase: 19,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });
  app.use(express.static(PUBLIC_DIR, {
    index: false,
    etag: true,
    maxAge: 0,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.js')) res.setHeader('Content-Type', 'application/javascript; charset=UTF-8');
      else if (filePath.endsWith('.css')) res.setHeader('Content-Type', 'text/css; charset=UTF-8');
      else if (filePath.endsWith('.html')) res.setHeader('Content-Type', 'text/html; charset=UTF-8');
      else if (filePath.endsWith('.svg')) res.setHeader('Content-Type', 'image/svg+xml; charset=UTF-8');
      else if (filePath.endsWith('.json')) res.setHeader('Content-Type', 'application/json; charset=UTF-8');
    }
  }));
  app.use(pageRoutes);
  app.use(createAuthRouter(store));
  app.use('/api/chat',createChatRouter(store));
  app.use('/api/ai', createAiRouter(store));
  app.use(notFound);
  app.use(errorHandler);
  // Initialize the Gemini client when an API key is configured. Without a key
  // the AI endpoints stay mounted and simply return empty suggestion lists.
  if (process.env.GEMINI_API_KEY) {
    geminiService.initializeAI(process.env.GEMINI_API_KEY, process.env.GEMINI_MODEL || geminiService.DEFAULT_MODEL);
  }
  return app;
}
module.exports = { createApp };
