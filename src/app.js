'use strict';

const path = require('path');
const express = require('express');

const securityHeaders = require('./middleware/security');
const { notFound, errorHandler } = require('./middleware/errors');
const pageRoutes = require('./routes/pages.routes');
const authRoutes = require('./routes/auth.routes');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(express.json({ limit: '16kb' }));

  app.get('/health', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      status: 'ok',
      service: 'group-chat-app',
      phase: 1,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString()
    });
  });

  app.use(
    express.static(PUBLIC_DIR, {
      index: false,
      etag: true,
      maxAge: 0
    })
  );

  app.use(pageRoutes);
  app.use(authRoutes);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };
