'use strict';
const { createApp } = require('./src/app');
const port = Number.parseInt(process.env.PORT, 10) || 3000;
const host = process.env.HOST || '127.0.0.1';
const app = createApp();
const server = app.listen(port, host, () => {
  console.log('Cove | Phase 2 authentication ready');
  console.log('http://' + host + ':' + port + '/signup');
  console.log('http://' + host + ':' + port + '/login');
  console.log('http://' + host + ':' + port + '/account');
});
function shutdown(signal) {
  console.log('Received ' + signal + '. Closing server.');
  server.close(() => { app.locals.store.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
module.exports = server;
