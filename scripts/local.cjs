// Explicit, loopback-only development mode. Never change production defaults.
Object.assign(process.env, {
  NODE_ENV: 'development',
  HOST: '127.0.0.1',
  MEDIA_STORAGE_MODE: 'local',
  APP_PUBLIC_URL: 'http://127.0.0.1:3000',
  PORT: '3000'
});
require('../server.js');
