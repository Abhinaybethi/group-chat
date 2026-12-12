'use strict';

const { createApp } = require('./src/app');

const port = Number.parseInt(process.env.PORT, 10) || 3000;
const host = process.env.HOST || '127.0.0.1';
const app = createApp();

const server = app.listen(port, host, () => {
  console.log('');
  console.log('  Cove · group-chat-app');
  console.log('  Phase 1 — signup and login frontend');
  console.log('  ➜  http://localhost:' + port + '/signup');
  console.log('  ➜  http://localhost:' + port + '/login');
  console.log('  ➜  http://localhost:' + port + '/health');
  console.log('');
  console.log('  No accounts are created in Phase 1. Nothing is stored.');
  console.log('');
});

function shutdown(signal) {
  console.log('\nReceived ' + signal + '. Shutting down cleanly…');
  server.close(() => {
    process.exit(0);
  });
  // Do not let a hung keep-alive connection block shutdown forever.
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = server;
