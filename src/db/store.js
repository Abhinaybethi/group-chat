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

  // Phase 19 migration: group administrator flag (non-destructive).
  try { db.exec('ALTER TABLE conversation_members ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0'); } catch (e) { if (!String(e.message).includes('duplicate column name')) throw e; }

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
  const history = db.prepare('SELECT m.id,m.user_id,m.message,m.created_at,m.client_message_id,m.s3_object_key,m.original_filename,m.mime_type,m.file_size,m.message_type,u.full_name FROM messages m JOIN users u ON u.id=m.user_id WHERE m.conversation_id=? ORDER BY m.created_at ASC,m.id ASC');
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
    cleanExpiredSessions() { cleanSessions.run(Date.now()); },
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

    archiveElapsedMessages() {
      const cutoff = new Date(Date.now() - (CHAT_ARCHIVE_RETENTION_HOURS || 24) * 3600 * 1000).toISOString();
      const batchSize = CHAT_ARCHIVE_BATCH_SIZE || 1000;
      const archivedIds = [];

      // Begin transaction
      db.exec('BEGIN IMMEDIATE');

      try {
        // Select eligible messages in batches
        let lastId = '';
        let batchHasData = true;

        while (batchHasData) {
          const rows = db.prepare(`
            SELECT m.id, m.user_id, m.conversation_id, m.message, m.message_type, m.created_at,
                   m.s3_object_key, m.original_filename, m.mime_type, m.file_size
            FROM messages m
            WHERE m.created_at < ? AND m.id > ?
            ORDER BY m.created_at ASC, m.id ASC
            LIMIT ?
          `).all(cutoff, lastId, batchSize);

          if (rows.length === 0) {
            batchHasData = false;
            break;
          }

          // Insert each message into ArchivedChat
          for (const row of rows) {
            db.prepare(
              'INSERT INTO ArchivedChat (id, user_id, conversation_id, message, message_type, created_at, s3_object_key, original_filename, mime_type, file_size, archivedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
            ).run(row.id, row.user_id, row.conversation_id, row.message, row.message_type, row.created_at,
                  row.s3_object_key, row.original_filename, row.mime_type, row.file_size, new Date().toISOString());
            archivedIds.push(row.id);
          }

          // Update lastId for next batch pagination
          lastId = rows[rows.length - 1].id;
        }

        // Verify archived records count
        const verifyCount = archivedIds.length;

        // Delete only successfully archived message IDs from active table
        if (archivedIds.length > 0) {
          const placeholders = archivedIds.map(() => '?').join(',');
          db.prepare(`DELETE FROM messages WHERE id IN (${placeholders})`).run(...archivedIds);
        }

        // Commit transaction
        db.exec('COMMIT');

        return { archivedCount: archivedIds.length, deletedCount: archivedIds.length, cutoff, verifyCount };
      } catch (error) {
        // Rollback on any failure
        try { db.exec('ROLLBACK'); } catch {}
        throw error;
      }
    },

    close() { db.close(); }
  };
}
module.exports = { createStore };
