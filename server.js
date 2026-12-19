'use strict';

// Load the local .env file before anything reads process.env. Variables that
// are already exported by the shell or by PM2 always take precedence.
const { loadEnv } = require('./src/config/env');
loadEnv();

const {attachLive}=require('./src/socket-io');
const { createApp } = require('./src/app');
const { createArchiveJob } = require('./src/jobs/archiveChat.job');
const port = Number.parseInt(process.env.PORT, 10) || 3000;
const host = process.env.HOST || '127.0.0.1';
const app = createApp();
const server = app.listen(port, host, () => {
  console.log('Cove | Live messaging ready');
  console.log('http://' + host + ':' + port + '/signup');
  console.log('http://' + host + ':' + port + '/login');
  console.log('http://' + host + ':' + port + '/account');
});
const live=attachLive(server,app);

// Phase 19G: the daily archive job is opt-in through CHAT_ARCHIVE_ENABLED so
// a misconfigured schedule can never silently remove messages in production.
let archiveJob = null;
if (String(process.env.CHAT_ARCHIVE_ENABLED || '').trim().toLowerCase() === 'true') {
  try {
    archiveJob = createArchiveJob(app.locals.store);
    console.log('[archiveChat] Scheduled archiving enabled');
  } catch (error) {
    console.error('[archiveChat] Failed to start archive job:', error.message);
  }
} else {
  console.log('[archiveChat] Scheduled archiving disabled (set CHAT_ARCHIVE_ENABLED=true to enable)');
}

function shutdown(signal) {
  console.log('Received ' + signal + '. Closing server.');
  if (archiveJob) {
    try { archiveJob.stop(); } catch {}
  }
  // io.close closes the HTTP server it is attached to, so wait for it before
  // releasing the store rather than calling server.close a second time.
  live.close(() => { app.locals.store.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
module.exports = server;
