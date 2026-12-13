'use strict';
const {attachLive}=require('./src/chat/live');
const { createApp } = require('./src/app');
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
function shutdown(signal) {
  console.log('Received ' + signal + '. Closing server.');
  // io.close closes the HTTP server it is attached to, so wait for it before
  // releasing the store rather than calling server.close a second time.
  live.close(() => { app.locals.store.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
module.exports = server;
