'use strict';
const path = require('node:path');
const express = require('express');
const securityHeaders = require('./middleware/security');
const { notFound, errorHandler } = require('./middleware/errors');
const pageRoutes = require('./routes/pages.routes');
const { createAuthRouter } = require('./routes/auth.routes');
const { createStore } = require('./db/store');
const {createChatRouter}=require('./routes/chat.routes');
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createApp(options = {}) {
  const app = express();
  const store = options.store || createStore(options.databasePath || process.env.DATABASE_PATH);
  app.locals.store = store;
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(express.json({ limit: '16kb' }));
  app.get('/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      status: 'ok', service: 'group-chat-app', phase: 2,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });
  app.use(express.static(PUBLIC_DIR, { index: false, etag: true, maxAge: 0 }));
  app.use(pageRoutes);
  app.use(createAuthRouter(store));
  app.use('/api/chat',createChatRouter(store));
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
module.exports = { createApp };
