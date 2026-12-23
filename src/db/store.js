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

  // Password reset requests (Phase 21). Token is stored as SHA-256 hash only.
  db.exec([
    'CREATE TABLE IF NOT EXISTS password_reset_requests (',
    'id TEXT PRIMARY KEY,',
    'user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,',
    'token_hash TEXT NOT NULL UNIQUE,',
    'created_at INTEGER NOT NULL,',
    'expires_at INTEGER NOT NULL,',
    'used_at INTEGER,',
    'revoked_at INTEGER',
    ');',
    'CREATE INDEX IF NOT EXISTS idx_prr_user ON password_reset_requests(user_id);',
    'CREATE INDEX IF NOT EXISTS idx_prr_expires ON password_reset_requests(expires_at);',
    'CREATE INDEX IF NOT EXISTS idx_prr_active ON password_reset_requests(user_id, used_at, revoked_at, expires_at);'
  ].join(' '));
  db.exec([
    'CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, name TEXT NOT NULL);',
    'CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), conversation_id TEXT NOT NULL REFERENCES conversations(id), message TEXT NOT NULL CHECK(length(message) BETWEEN 1 AND 2000), created_at TEXT NOT NULL, s3_object_key TEXT, original_filename TEXT, mime_type TEXT, file_size INTEGER, message_type TEXT DEFAULT \'text\')'
  ].join(' '));
  // Phase 12 migrations (safe to re-run).
  try { db.exec("ALTER TABLE conversations ADD COLUMN type TEXT NOT NULL DEFAULT 'public'"); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }
  try { db.exec("ALTER TABLE conversations ADD COLUMN direct_key TEXT"); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }
  try { db.exec("ALTER TABLE messages ADD COLUMN client_message_id TEXT"); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }
  try { db.exec("ALTER TABLE messages ADD COLUMN s3_object_key TEXT"); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }
  try { db.exec("ALTER TABLE messages ADD COLUMN original_filename TEXT"); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }
  try { db.exec("ALTER TABLE messages ADD COLUMN mime_type TEXT"); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }
  try { db.exec("ALTER TABLE messages ADD COLUMN file_size INTEGER"); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }
  try { db.exec("ALTER TABLE messages ADD COLUMN message_type TEXT DEFAULT 'text'"); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }
  db.exec("INSERT OR IGNORE INTO conversations (id,name,type) VALUES ('team','Project Team','public'),('design','Design Studio','public'),('friends','Weekend Crew','public');");
  db.exec("CREATE TABLE IF NOT EXISTS conversation_members (conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(conversation_id, user_id)); CREATE INDEX IF NOT EXISTS idx_members_user ON conversation_members(user_id); CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_direct_key ON conversations(direct_key) WHERE direct_key IS NOT NULL; CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_id ON messages(conversation_id, user_id, client_message_id) WHERE client_message_id IS NOT NULL;");

  // Phase 19H: conversation history index (bounded pagination support).
  db.exec("CREATE INDEX IF NOT EXISTS idx_messages_convo_created ON messages(conversation_id, created_at);");

  // Phase 19 migration: group administrator flag (non-destructive).
  try { db.exec('ALTER TABLE conversation_members ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0'); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }

  // Phase 19G migration: delivery and read receipts (non-destructive).
  // Without these columns the acknowledgement was written to a transient
  // object and lost, so the sender never saw "Delivered" or "Read".
  try { db.exec('ALTER TABLE messages ADD COLUMN delivered_at TEXT'); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }
  try { db.exec('ALTER TABLE messages ADD COLUMN read_at TEXT'); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }

  // Phase 19: short-lived cache for Gemini suggestion results.
  db.exec([
    'CREATE TABLE IF NOT EXISTS suggestion_cache (',
    'cache_key TEXT PRIMARY KEY,',
    'data TEXT NOT NULL,',
    'expires_at INTEGER NOT NULL',
    ')'
  ].join(' '));

  // Phase 17: Create ArchivedChat table (non-destructive migration).
  try {
    db.exec([
      'CREATE TABLE IF NOT EXISTS ArchivedChat (',
      'id TEXT PRIMARY KEY,',
      'user_id TEXT NOT NULL REFERENCES users(id),',
      'conversation_id TEXT NOT NULL REFERENCES conversations(id),',
      'message TEXT NOT NULL,',
      'message_type TEXT NOT NULL DEFAULT \'text\',',
      'created_at TEXT NOT NULL,',
      's3_object_key TEXT,',
      'original_filename TEXT,',
      'mime_type TEXT,',
      'file_size INTEGER,',
      'archivedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP',
      ')'
    ].join(' '));
    // Add indexes for archived table performance
    db.exec('CREATE INDEX IF NOT EXISTS idx_archived_created_at ON ArchivedChat(created_at)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_archived_convo_created ON ArchivedChat(conversation_id, created_at)');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_archived_id ON ArchivedChat(id)');
  } catch (e) {
    if (!String(e.message).includes('already exists') && !String(e.message).includes('duplicate')) throw e;
  }

  const publicRooms = db.prepare("SELECT id,name,type FROM conversations WHERE type IN ('public','community') ORDER BY name");
  const room = db.prepare('SELECT id,name,type,direct_key FROM conversations WHERE id=?');
  const insertMessage = db.prepare('INSERT INTO messages (id,user_id,conversation_id,message,created_at,s3_object_key,original_filename,mime_type,file_size,client_message_id,message_type) VALUES (?,?,?,?,?,?,?,?,?,?,?)');
  const history = db.prepare('SELECT m.id,m.user_id,m.message,m.created_at,m.client_message_id,m.s3_object_key,m.original_filename,m.mime_type,m.file_size,m.message_type,m.delivered_at,m.read_at,u.full_name FROM messages m JOIN users u ON u.id=m.user_id WHERE m.conversation_id=? ORDER BY m.created_at ASC,m.id ASC');
  const findMessageByClientId = db.prepare('SELECT m.id,m.user_id,m.message,m.created_at,m.client_message_id,m.s3_object_key,m.original_filename,m.mime_type,m.file_size,m.message_type,u.full_name FROM messages m JOIN users u ON u.id=m.user_id WHERE m.conversation_id=? AND m.user_id=? AND m.client_message_id=?');
  const insertUser = db.prepare('INSERT INTO users(id, full_name, email, phone, country, password_hash) VALUES (?, ?, ?, ?, ?, ?)');
  const byEmail = db.prepare('SELECT * FROM users WHERE email = ?');
  const byPhone = db.prepare('SELECT * FROM users WHERE phone = ?');
  const byId = db.prepare('SELECT id, full_name, email, phone, country FROM users WHERE id = ?');
  const newSession = db.prepare('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)');
  const findSession = db.prepare(
    'SELECT users.id, users.full_name, users.email, users.phone, users.country ' +
    'FROM sessions JOIN users ON users.id = sessions.user_id ' +
    'WHERE sessions.token_hash = ? AND sessions.expires_at > ?'
  );
  const deleteSession = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  const cleanSessions = db.prepare('DELETE FROM sessions WHERE expires_at <= ?');
  const deleteSessionsByUser = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const insertReset = db.prepare('INSERT INTO password_reset_requests (id, user_id, token_hash, created_at, expires_at) VALUES (?,?,?,?,?)');
  const findResetByHash = db.prepare(`SELECT prr.*, u.email, u.full_name FROM password_reset_requests prr JOIN users u ON u.id = prr.user_id WHERE prr.token_hash = ?`);
  const revokeActiveResetsByUser = db.prepare('UPDATE password_reset_requests SET revoked_at = ? WHERE user_id = ? AND used_at IS NULL AND revoked_at IS NULL');
  const consumeReset = db.prepare('UPDATE password_reset_requests SET used_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ?');
  const revokeResetById = db.prepare('UPDATE password_reset_requests SET revoked_at = ? WHERE id = ? AND used_at IS NULL AND revoked_at IS NULL');
  const cleanResets = db.prepare('DELETE FROM password_reset_requests WHERE (expires_at <= ? OR (used_at IS NOT NULL AND used_at <= ?) OR (revoked_at IS NOT NULL AND revoked_at <= ?))');
  const insertConversation = db.prepare('INSERT INTO conversations (id,name,type,direct_key) VALUES (?,?,?,?)');
  const insertMember = db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id,user_id) VALUES (?,?)');
  const findMembership = db.prepare('SELECT 1 AS ok FROM conversation_members WHERE conversation_id=? AND user_id=?');
  const findDirectByKey = db.prepare("SELECT id,name,type,direct_key FROM conversations WHERE type='direct' AND direct_key=?");
  const listDirectForUser = db.prepare(
    "SELECT c.id,c.name,c.type,c.direct_key, " +
    "u.id AS other_id, u.full_name AS other_name, u.email AS other_email " +
    "FROM conversations c " +
    "JOIN conversation_members me ON me.conversation_id=c.id AND me.user_id=? " +
    "JOIN conversation_members other ON other.conversation_id=c.id AND other.user_id<>? " +
    "JOIN users u ON u.id=other.user_id " +
    "WHERE c.type='direct' ORDER BY c.id"
  );
  const listMemberIds = db.prepare('SELECT user_id FROM conversation_members WHERE conversation_id=?');
  // Phase 19: group membership queries.
  const listGroupsForUser = db.prepare(
    "SELECT c.id,c.name,c.type FROM conversations c JOIN conversation_members m ON m.conversation_id=c.id WHERE m.user_id=? AND c.type='group' ORDER BY c.name COLLATE NOCASE"
  );
  const listGroupMemberRows = db.prepare(
    'SELECT u.id,u.full_name,u.email,m.is_admin,m.joined_at FROM conversation_members m JOIN users u ON u.id=m.user_id WHERE m.conversation_id=? ORDER BY m.is_admin DESC,u.full_name COLLATE NOCASE'
  );
  const countGroupMembers = db.prepare('SELECT COUNT(*) AS n FROM conversation_members WHERE conversation_id=?');
  const groupAdminFlag = db.prepare('SELECT is_admin FROM conversation_members WHERE conversation_id=? AND user_id=?');
  const insertGroupMember = db.prepare('INSERT OR IGNORE INTO conversation_members(conversation_id,user_id,is_admin) VALUES (?,?,?)');
  const deleteGroupMember = db.prepare('DELETE FROM conversation_members WHERE conversation_id=? AND user_id=?');
  const renameGroupConversation = db.prepare("UPDATE conversations SET name=? WHERE id=? AND type='group'");
  const groupConversationById = db.prepare("SELECT id,name,type FROM conversations WHERE id=? AND type='group'");
  // Phase 19: Gemini suggestion cache.
  const getSuggestionCacheRow = db.prepare('SELECT data FROM suggestion_cache WHERE cache_key=? AND expires_at>?');
  const upsertSuggestionCacheRow = db.prepare('INSERT OR REPLACE INTO suggestion_cache(cache_key,data,expires_at) VALUES (?,?,?)');
  const pruneSuggestionCacheRows = db.prepare('DELETE FROM suggestion_cache WHERE expires_at<=?');
  const updateUserName = db.prepare('UPDATE users SET full_name=? WHERE id=?');

  function mapMessage(m) {
    return {
      id: m.id,
      userId: m.user_id,
      text: m.message,
      at: m.created_at,
      sender: m.full_name,
      clientMessageId: m.client_message_id || null,
      messageType: m.message_type || 'text',
      delivered: Boolean(m.delivered_at),
      read: Boolean(m.read_at),
      deliveredAt: m.delivered_at || null,
      readAt: m.read_at || null,
      attachment: m.s3_object_key ? {
        s3ObjectKey: m.s3_object_key,
        originalFilename: m.original_filename || null,
        mimeType: m.mime_type || null,
        fileSize: typeof m.file_size === 'number' ? m.file_size : null,
        messageType: m.message_type || 'text'
      } : null
    };
  }
  function directKey(userA, userB) {
    return [userA, userB].sort().join(':');
  }
  function canAccessConversation(id, userId) {
    const c = room.get(id);
    if (!c) return false;
    // Public conversations and communities are open to every signed-in user.
    if (c.type === 'public' || c.type === 'community') return true;
    if (!userId) return false;
    return !!findMembership.get(id, userId);
  }

  return {
    createUser({ fullName, email, phone, country, passwordHash }) {
      const id = crypto.randomUUID();
      insertUser.run(id, fullName, email, phone, country, passwordHash);
      return { id, fullName, email, phone, country };
    },
    findUser(type, identifier) {
      return (type === 'email' ? byEmail : byPhone).get(identifier) || null;
    },
    findUserById(id) {
      const user = byId.get(id);
      return user ? { id: user.id, fullName: user.full_name, email: user.email, phone: user.phone, country: user.country } : null;
    },
    updateDisplayName(userId, fullName) {
      const trimmed = typeof fullName === 'string' ? fullName.trim() : '';
      if (!trimmed || trimmed.length > 80) return null;
      if (!byId.get(userId)) return null;
      updateUserName.run(trimmed, userId);
      return this.findUserById(userId);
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
    revokeSessionsForUser(userId) { deleteSessionsByUser.run(userId); },
    cleanExpiredSessions() { cleanSessions.run(Date.now()); },
    updatePasswordHash(userId, passwordHash) {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
    },
    createPasswordResetRequest(userId, tokenHash, expiresAt) {
      const now = Date.now();
      const id = crypto.randomUUID();
      db.exec('BEGIN IMMEDIATE');
      try {
        revokeActiveResetsByUser.run(now, userId);
        insertReset.run(id, userId, tokenHash, now, expiresAt);
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch {}
        throw e;
      }
      return { id, userId, expiresAt };
    },
    getPasswordResetByHash(tokenHash) {
      const row = findResetByHash.get(tokenHash);
      if (!row) return null;
      return { id: row.id, userId: row.user_id, email: row.email, fullName: row.full_name, expiresAt: row.expires_at, usedAt: row.used_at, revokedAt: row.revoked_at, createdAt: row.created_at };
    },
    consumePasswordResetRequest(id, now = Date.now()) {
      const result = consumeReset.run(now, id, now);
      return result.changes === 1;
    },
    revokePasswordResetRequest(id, now = Date.now()) {
      revokeResetById.run(now, id);
    },
    cleanupPasswordResetRequests(retentionMs = 24 * 60 * 60 * 1000) {
      const cutoff = Date.now() - retentionMs;
      cleanResets.run(Date.now(), cutoff, cutoff);
    },
    revokePasswordResetRequestsForUser(userId, now = Date.now()) {
      revokeActiveResetsByUser.run(now, userId);
    },
    completePasswordReset({ resetId, userId, passwordHash, now = Date.now() }) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const consumed = consumeReset.run(now, resetId, now);
        if (consumed.changes !== 1) {
          db.exec('ROLLBACK');
          return false;
        }
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
        deleteSessionsByUser.run(userId);
        revokeActiveResetsByUser.run(now, userId);
        db.exec('COMMIT');
        return true;
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch {}
        throw e;
      }
    },
    listConversations(userId) {
      const publics = publicRooms.all().map((c) => ({ id: c.id, name: c.name, type: c.type || 'public' }));
      if (!userId) return publics;
      const directs = listDirectForUser.all(userId, userId).map((c) => ({
        id: c.id,
        name: c.other_name,
        type: 'direct',
        directKey: c.direct_key,
        participant: { id: c.other_id, fullName: c.other_name, email: c.other_email }
      }));
      const groups = listGroupsForUser.all(userId).map((c) => ({
        id: c.id,
        name: c.name,
        type: 'group',
        memberCount: countGroupMembers.get(c.id).n,
        isAdmin: !!groupAdminFlag.get(c.id, userId)?.is_admin
      }));
      return publics.concat(directs, groups);
    },

    // Phase 19: public communities are open rooms anyone can join.
    createCommunityConversation(name, creatorId) {
      const trimmed = typeof name === 'string' ? name.trim() : '';
      if (!trimmed || trimmed.length > 80) return null;
      if (creatorId && !byId.get(creatorId)) return null;
      const id = crypto.randomUUID();
      const tx = db.prepare('BEGIN IMMEDIATE');
      const commit = db.prepare('COMMIT');
      const rollback = db.prepare('ROLLBACK');
      try {
        tx.run();
        insertConversation.run(id, trimmed, 'community', null);
        if (creatorId) insertMember.run(id, creatorId);
        commit.run();
      } catch (error) {
        try { rollback.run(); } catch {}
        throw error;
      }
      return { id, name: trimmed, type: 'community' };
    },

    // Phase 19: private group management.
    createGroupConversation(name, creatorId, memberIds = []) {
      const trimmed = typeof name === 'string' ? name.trim() : '';
      if (!trimmed || trimmed.length > 80) return null;
      if (!creatorId || !byId.get(creatorId)) return null;
      const id = crypto.randomUUID();
      const tx = db.prepare('BEGIN IMMEDIATE');
      const commit = db.prepare('COMMIT');
      const rollback = db.prepare('ROLLBACK');
      try {
        tx.run();
        insertConversation.run(id, trimmed, 'group', null);
        insertGroupMember.run(id, creatorId, 1);
        for (const memberId of Array.isArray(memberIds) ? memberIds : []) {
          if (typeof memberId !== 'string' || memberId === creatorId) continue;
          if (!byId.get(memberId)) continue;
          insertGroupMember.run(id, memberId, 0);
        }
        commit.run();
      } catch (error) {
        try { rollback.run(); } catch {}
        throw error;
      }
      return this.getGroup(id);
    },
    listGroups(userId) {
      if (!userId) return [];
      return listGroupsForUser.all(userId).map((c) => ({
        id: c.id,
        name: c.name,
        type: 'group',
        memberCount: countGroupMembers.get(c.id).n,
        isAdmin: !!groupAdminFlag.get(c.id, userId)?.is_admin
      }));
    },
    getGroup(id) {
      const group = groupConversationById.get(id);
      if (!group) return null;
      const members = listGroupMemberRows.all(id).map((m) => ({
        id: m.id,
        fullName: m.full_name,
        email: m.email,
        isAdmin: !!m.is_admin,
        joinedAt: m.joined_at
      }));
      return {
        id: group.id,
        name: group.name,
        type: 'group',
        memberCount: members.length,
        members
      };
    },
    listGroupMembers(id) {
      if (!groupConversationById.get(id)) return [];
      return listGroupMemberRows.all(id).map((m) => ({
        id: m.id,
        fullName: m.full_name,
        email: m.email,
        isAdmin: !!m.is_admin,
        joinedAt: m.joined_at
      }));
    },
    isGroupAdmin(groupId, userId) {
      if (!groupId || !userId) return false;
      const row = groupAdminFlag.get(groupId, userId);
      return !!(row && row.is_admin);
    },
    isGroupMember(groupId, userId) {
      if (!groupId || !userId) return false;
      return !!groupAdminFlag.get(groupId, userId);
    },
    addMembersToGroup(groupId, userIds, requesterId) {
      if (!groupConversationById.get(groupId)) return { ok: false, code: 'CHAT_NOT_FOUND' };
      if (!this.isGroupAdmin(groupId, requesterId)) return { ok: false, code: 'FORBIDDEN' };
      const added = [];
      for (const userId of Array.isArray(userIds) ? userIds : []) {
        if (typeof userId !== 'string') continue;
        if (!byId.get(userId)) continue;
        if (this.isGroupMember(groupId, userId)) continue;
        insertGroupMember.run(groupId, userId, 0);
        added.push(userId);
      }
      return { ok: true, added, memberCount: countGroupMembers.get(groupId).n };
    },
    removeMemberFromGroup(groupId, targetUserId, requesterId) {
      if (!groupConversationById.get(groupId)) return { ok: false, code: 'CHAT_NOT_FOUND' };
      if (typeof targetUserId !== 'string' || !targetUserId) return { ok: false, code: 'MISSING_PARAMS' };
      const isSelf = targetUserId === requesterId;
      if (!isSelf && !this.isGroupAdmin(groupId, requesterId)) return { ok: false, code: 'FORBIDDEN' };
      if (!this.isGroupMember(groupId, targetUserId)) return { ok: false, code: 'NOT_A_MEMBER' };
      // An admin cannot remove the last remaining administrator.
      if (!isSelf && this.isGroupAdmin(groupId, targetUserId)) {
        const admins = listGroupMemberRows.all(groupId).filter((m) => m.is_admin);
        if (admins.length <= 1) return { ok: false, code: 'LAST_ADMIN' };
      }
      deleteGroupMember.run(groupId, targetUserId);
      return { ok: true, removed: targetUserId, memberCount: countGroupMembers.get(groupId).n };
    },
    renameGroup(groupId, newName, requesterId) {
      if (!groupConversationById.get(groupId)) return { ok: false, code: 'CHAT_NOT_FOUND' };
      if (!this.isGroupAdmin(groupId, requesterId)) return { ok: false, code: 'FORBIDDEN' };
      const trimmed = typeof newName === 'string' ? newName.trim() : '';
      if (!trimmed || trimmed.length > 80) return { ok: false, code: 'INVALID_GROUP_NAME' };
      renameGroupConversation.run(trimmed, groupId);
      return { ok: true, group: this.getGroup(groupId) };
    },
    leaveGroup(groupId, userId) {
      if (!groupConversationById.get(groupId)) return { ok: false, code: 'CHAT_NOT_FOUND' };
      if (!this.isGroupMember(groupId, userId)) return { ok: false, code: 'NOT_A_MEMBER' };
      const admins = listGroupMemberRows.all(groupId).filter((m) => m.is_admin);
      if (this.isGroupAdmin(groupId, userId) && admins.length <= 1) {
        // Promote the longest-standing remaining member so the group stays manageable.
        const remaining = listGroupMemberRows.all(groupId).filter((m) => !m.is_admin);
        if (remaining.length > 0) insertGroupMember.run(groupId, remaining[0].id, 1);
      }
      deleteGroupMember.run(groupId, userId);
      return { ok: true, left: userId };
    },
    hasConversation(id) { return !!room.get(id); },
    getConversation(id) {
      const c = room.get(id);
      return c ? { id: c.id, name: c.name, type: c.type || 'public', directKey: c.direct_key || null } : null;
    },
    canAccessConversation,
    isConversationMember(conversationId, userId) {
      return canAccessConversation(conversationId, userId);
    },
    listConversationMemberIds(conversationId) {
      return listMemberIds.all(conversationId).map((row) => row.user_id);
    },
    createOrGetDirectConversation(userId, otherUserId) {
      if (!userId || !otherUserId || userId === otherUserId) return null;
      const other = byId.get(otherUserId);
      if (!other) return null;
      const key = directKey(userId, otherUserId);
      const existing = findDirectByKey.get(key);
      if (existing) {
        insertMember.run(existing.id, userId);
        insertMember.run(existing.id, otherUserId);
        return { id: existing.id, name: other.full_name, type: 'direct', directKey: key, participant: { id: other.id, fullName: other.full_name, email: other.email } };
      }
      const id = crypto.randomUUID();
      const tx = db.prepare('BEGIN IMMEDIATE');
      const commit = db.prepare('COMMIT');
      const rollback = db.prepare('ROLLBACK');
      try {
        tx.run();
        const again = findDirectByKey.get(key);
        if (again) {
          rollback.run();
          insertMember.run(again.id, userId);
          insertMember.run(again.id, otherUserId);
          return { id: again.id, name: other.full_name, type: 'direct', directKey: key, participant: { id: other.id, fullName: other.full_name, email: other.email } };
        }
        insertConversation.run(id, 'Direct message', 'direct', key);
        insertMember.run(id, userId);
        insertMember.run(id, otherUserId);
        commit.run();
        return { id, name: other.full_name, type: 'direct', directKey: key, participant: { id: other.id, fullName: other.full_name, email: other.email } };
      } catch (error) {
        try { rollback.run(); } catch {}
        const raced = findDirectByKey.get(key);
        if (raced) return { id: raced.id, name: other.full_name, type: 'direct', directKey: key, participant: { id: other.id, fullName: other.full_name, email: other.email } };
        throw error;
      }
    },
    listMessages(id) { return history.all(id).map(mapMessage); },

    /**
     * Record that a message reached a recipient.
     * The first delivery wins so the original timestamp is preserved.
     * @param {string} messageId
     * @returns {boolean} true when the state changed
     */
    markMessageDelivered(messageId) {
      if (!messageId) return false;
      const result = db.prepare(
        'UPDATE messages SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL'
      ).run(new Date().toISOString(), messageId);
      return result.changes > 0;
    },

    /**
     * Record that a recipient read a message. Reading implies delivery.
     * @param {string} messageId
     * @returns {boolean} true when the state changed
     */
    markMessageRead(messageId) {
      if (!messageId) return false;
      const now = new Date().toISOString();
      const result = db.prepare(
        'UPDATE messages SET read_at = ?, delivered_at = COALESCE(delivered_at, ?) WHERE id = ? AND read_at IS NULL'
      ).run(now, now, messageId);
      return result.changes > 0;
    },

    /**
     * Read the receipt state of one message.
     * @param {string} messageId
     * @returns {{delivered: boolean, read: boolean, deliveredAt: string|null, readAt: string|null}|null}
     */
    getMessageReceipt(messageId) {
      if (!messageId) return null;
      const row = db.prepare('SELECT delivered_at, read_at FROM messages WHERE id = ?').get(messageId);
      if (!row) return null;
      return {
        delivered: Boolean(row.delivered_at),
        read: Boolean(row.read_at),
        deliveredAt: row.delivered_at || null,
        readAt: row.read_at || null
      };
    },

    // Phase 19: suggestion cache accessors used by the AI suggestion service.
    getSuggestionCache(key) {
      const row = getSuggestionCacheRow.get(key, Date.now());
      return row ? { data: row.data } : null;
    },
    setSuggestionCache(key, data, expiresAt) {
      upsertSuggestionCacheRow.run(key, data, expiresAt);
      if (Math.random() < 0.1) pruneSuggestionCacheRows.run(Date.now());
    },
    createMessage(conversationId, user, text, clientMessageId, options = {}) {
      const normalizedClientId = typeof clientMessageId === 'string' && clientMessageId.trim() ? clientMessageId.trim().slice(0, 100) : null;
      const messageType = options.messageType || 'text';
      const attachment = options.attachment || {};
      const s3ObjectKey = typeof attachment.s3ObjectKey === 'string' && attachment.s3ObjectKey ? attachment.s3ObjectKey : null;
      const originalFilename = typeof attachment.originalFilename === 'string' && attachment.originalFilename ? attachment.originalFilename.slice(0, 255) : null;
      const mimeType = typeof attachment.mimeType === 'string' && attachment.mimeType ? attachment.mimeType.slice(0, 120) : null;
      const fileSize = Number.isFinite(attachment.fileSize) ? attachment.fileSize : null;
      if (normalizedClientId) {
        const existing = findMessageByClientId.get(conversationId, user.id, normalizedClientId);
        if (existing) return mapMessage(existing);
      }
      const id = crypto.randomUUID(), at = new Date().toISOString();
      try {
        insertMessage.run(id, user.id, conversationId, text, at, s3ObjectKey, originalFilename, mimeType, fileSize, normalizedClientId, messageType);
      } catch (error) {
        if (normalizedClientId && String(error.code || '').includes('SQLITE_CONSTRAINT')) {
          const existing = findMessageByClientId.get(conversationId, user.id, normalizedClientId);
          if (existing) return mapMessage(existing);
        }
        throw error;
      }
      return {
        id, userId: user.id, text, at, sender: user.fullName,
        clientMessageId: normalizedClientId,
        messageType,
        delivered: false,
        read: false,
        deliveredAt: null,
        readAt: null,
        attachment: s3ObjectKey ? { s3ObjectKey, originalFilename, mimeType, fileSize, messageType } : null
      };
    },
    ensureArchivedChatTable() {
      try {
        db.exec([
          'CREATE TABLE IF NOT EXISTS ArchivedChat (',
          'id TEXT PRIMARY KEY,',
          'user_id TEXT NOT NULL REFERENCES users(id),',
          'conversation_id TEXT NOT NULL REFERENCES conversations(id),',
          'message TEXT NOT NULL,',
          'message_type TEXT NOT NULL DEFAULT \'text\',',
          'created_at TEXT NOT NULL,',
          's3_object_key TEXT,',
          'original_filename TEXT,',
          'mime_type TEXT,',
          'file_size INTEGER,',
          'archivedAt TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP',
          ')'
        ].join(' '));
        // Add indexes for archived table performance
        db.exec('CREATE INDEX IF NOT EXISTS idx_archived_created_at ON ArchivedChat(created_at)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_archived_convo_created ON ArchivedChat(conversation_id, created_at)');
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_archived_id ON ArchivedChat(id)');
      } catch (e) {
        if (!String(e.message).includes('already exists') && !String(e.message).includes('duplicate')) throw e;
      }
    },

    /**
     * Move messages older than the retention window into the archive table.
     *
     * The cursor is a composite (created_at, id) key so that batching can
     * never skip a row whose UUID sorts before the previous row's id.
     * The whole run is a single transaction: if any insert fails, nothing is
     * removed from the active table.
     */
    archiveElapsedMessages(options = {}) {
      const retentionHours = Number.parseInt(
        options.retentionHours !== undefined
          ? options.retentionHours
          : process.env.CHAT_ARCHIVE_RETENTION_HOURS,
        10
      );
      const hours = Number.isFinite(retentionHours) && retentionHours > 0 ? retentionHours : 24;
      const parsedBatch = Number.parseInt(
        options.batchSize !== undefined ? options.batchSize : process.env.CHAT_ARCHIVE_BATCH_SIZE,
        10
      );
      const batchSize = Number.isFinite(parsedBatch) && parsedBatch > 0 ? parsedBatch : 1000;
      const cutoff = new Date(Date.now() - hours * 3600 * 1000).toISOString();
      const archivedIds = [];
      const alreadyArchived = [];

      // Begin transaction
      db.exec('BEGIN IMMEDIATE');

      try {
        // Select eligible messages in batches using a composite cursor.
        let lastCreatedAt = '';
        let lastId = '';
        let batchHasData = true;

        while (batchHasData) {
          const rows = db.prepare(`
            SELECT m.id, m.user_id, m.conversation_id, m.message, m.message_type, m.created_at,
                   m.s3_object_key, m.original_filename, m.mime_type, m.file_size
            FROM messages m
            WHERE m.created_at < ?
              AND (m.created_at, m.id) > (?, ?)
            ORDER BY m.created_at ASC, m.id ASC
            LIMIT ?
          `).all(cutoff, lastCreatedAt, lastId, batchSize);

          if (rows.length === 0) {
            batchHasData = false;
            break;
          }

          // Insert each message into ArchivedChat. A row that is already
          // archived is left untouched so repeated runs never duplicate it.
          for (const row of rows) {
            const result = db.prepare(
              'INSERT OR IGNORE INTO ArchivedChat (id, user_id, conversation_id, message, message_type, created_at, s3_object_key, original_filename, mime_type, file_size, archivedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(row.id, row.user_id, row.conversation_id, row.message, row.message_type, row.created_at,
                  row.s3_object_key, row.original_filename, row.mime_type, row.file_size, new Date().toISOString());
            if (result && result.changes > 0) archivedIds.push(row.id);
            else alreadyArchived.push(row.id);
          }

          // Advance the composite cursor for the next batch.
          const last = rows[rows.length - 1];
          lastCreatedAt = last.created_at;
          lastId = last.id;
        }

        // Verify archived records count
        const verifyCount = archivedIds.length;

        // Delete only successfully archived message IDs from active table
        const removable = archivedIds.concat(alreadyArchived);
        if (removable.length > 0) {
          const placeholders = removable.map(() => '?').join(',');
          db.prepare(`DELETE FROM messages WHERE id IN (${placeholders})`).run(...removable);
        }

        // Commit transaction
        db.exec('COMMIT');

        return {
          archivedCount: archivedIds.length,
          deletedCount: removable.length,
          skippedCount: alreadyArchived.length,
          cutoff,
          retentionHours: hours,
          batchSize,
          verifyCount
        };
      } catch (error) {
        // Rollback on any failure
        try { db.exec('ROLLBACK'); } catch {}
        throw error;
      }
    },

    /**
     * Read archived messages for a conversation.
     *
     * The newest page is returned first and each page is ordered
     * chronologically, so a caller can keep walking backwards through the
     * archive with the `before` cursor.
     *
     * @param {string} conversationId
     * @param {{limit?: number, before?: {createdAt?: string, id?: string}}} [options]
     * @returns {{messages: Array<Object>, hasMore: boolean}}
     */
    listArchivedMessages(conversationId, options = {}) {
      if (!conversationId) return { messages: [], hasMore: false };
      const parsedLimit = Number.parseInt(options.limit, 10);
      const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 200) : 50;
      const beforeCreatedAt = options.before && typeof options.before.createdAt === 'string'
        ? options.before.createdAt
        : null;
      const beforeId = options.before && typeof options.before.id === 'string'
        ? options.before.id
        : null;

      // "before" means strictly older than the cursor. One extra row is
      // fetched so the caller learns whether older messages still exist.
      const rows = beforeCreatedAt
        ? db.prepare(`
            SELECT a.id, a.user_id, a.conversation_id, a.message, a.message_type, a.created_at,
                   a.s3_object_key, a.original_filename, a.mime_type, a.file_size, u.full_name
            FROM ArchivedChat a JOIN users u ON u.id = a.user_id
            WHERE a.conversation_id = ? AND (a.created_at, a.id) < (?, ?)
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ?
          `).all(conversationId, beforeCreatedAt, beforeId || '', limit + 1)
        : db.prepare(`
            SELECT a.id, a.user_id, a.conversation_id, a.message, a.message_type, a.created_at,
                   a.s3_object_key, a.original_filename, a.mime_type, a.file_size, u.full_name
            FROM ArchivedChat a JOIN users u ON u.id = a.user_id
            WHERE a.conversation_id = ?
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ?
          `).all(conversationId, limit + 1);

      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit).reverse();
      return { messages: page.map(mapMessage), hasMore };
    },

    /**
     * Find one archived message by id inside a conversation.
     * @param {string} conversationId
     * @param {string} messageId
     * @returns {Object|null}
     */
    findArchivedMessage(conversationId, messageId) {
      if (!conversationId || !messageId) return null;
      const row = db.prepare(`
        SELECT a.id, a.user_id, a.conversation_id, a.message, a.message_type, a.created_at,
               a.s3_object_key, a.original_filename, a.mime_type, a.file_size, u.full_name
        FROM ArchivedChat a JOIN users u ON u.id = a.user_id
        WHERE a.conversation_id = ? AND a.id = ?
      `).get(conversationId, messageId);
      return row ? mapMessage(row) : null;
    },

    /**
     * Count the archived messages of a conversation.
     * @param {string} conversationId
     * @returns {number}
     */
    countArchivedMessages(conversationId) {
      if (!conversationId) return 0;
      const row = db.prepare('SELECT COUNT(*) AS n FROM ArchivedChat WHERE conversation_id = ?').get(conversationId);
      return row ? row.n : 0;
    },

    close() { db.close(); }
  };
}
module.exports = { createStore };
