'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function createStore(filename = path.join(process.cwd(), 'data', 'cove.sqlite')) {
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  if (filename !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  db.exec([
    'CREATE TABLE IF NOT EXISTS users (',
    'id TEXT PRIMARY KEY, full_name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,',
    'phone TEXT NOT NULL UNIQUE, country TEXT NOT NULL, password_hash TEXT NOT NULL,',
    'created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP',
    ');',
    'CREATE TABLE IF NOT EXISTS sessions (',
    'token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,',
    'expires_at INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP',
    ');',
    'CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);',
    'CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);'
  ].join(' '));
  const insertUser = db.prepare('INSERT INTO users(id, full_name, email, phone, country, password_hash) VALUES (?, ?, ?, ?, ?, ?)');
  const byEmail = db.prepare('SELECT * FROM users WHERE email = ?');
  const byPhone = db.prepare('SELECT * FROM users WHERE phone = ?');
  const newSession = db.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)');
  const findSession = db.prepare(
    'SELECT users.id, users.full_name, users.email, users.phone, users.country ' +
    'FROM sessions JOIN users ON users.id = sessions.user_id ' +
    'WHERE sessions.token_hash = ? AND sessions.expires_at > ?'
  );
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const cleanSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  return {
    createUser({ fullName, email, phone, country, passwordHash }) {
      const id = crypto.randomUUID();
      insertUser.run(id, fullName, email, phone, country, passwordHash);
      return { id, fullName, email, phone, country };
    },
    findUser(type, identifier) {
      return (type === 'email' ? byEmail : byPhone).get(identifier) || null;
    },
    saveSession(tokenHash, userId, expiresAt) { newSession.run(tokenHash, userId, expiresAt); },
    getSession(tokenHash) {
      const user = findSession.get(tokenHash, Date.now());
      return user ? {
        id: user.id, fullName: user.full_name, email: user.email,
        phone: user.phone, country: user.country
      } : null;
    },
    revokeSession(tokenHash) { deleteSession.run(tokenHash); },
    cleanExpiredSessions() { cleanSessions.run(Date.now()); },
    close() { db.close(); }
  };
}
module.exports = { createStore };
