'use strict';
const { requireSession } = require('./middleware');
const SWEEP_INTERVAL_MS = 10000;

/**
 * Disconnect every socket authenticated with a revoked session token.
 * Called immediately by the logout route.
 */
function disconnectSession(io, tokenHash) {
  if (!tokenHash) return;
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data.tokenHash === tokenHash) socket.disconnect(true);
  }
}

/**
 * Periodically drop sockets whose session expired or was revoked without a
 * logout. Returns a stop function so shutdown can clear the timer.
 */
function startSessionSweep(io, store, intervalMs = SWEEP_INTERVAL_MS) {
  const timer = setInterval(() => {
    for (const socket of io.sockets.sockets.values()) {
      if (!requireSession(socket, store)) socket.disconnect(true);
    }
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return function stopSessionSweep() {
    clearInterval(timer);
  };
}

module.exports = { disconnectSession, startSessionSweep };
