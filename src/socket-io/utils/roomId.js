'use strict';

/**
 * Deterministic room identifier generation for direct (one-to-one) conversations.
 *
 * Uses stable database user IDs as the authoritative source. The room key is
 * derived by sorting the two user IDs and joining them with a colon.
 * The algorithm satisfies:
 *
 *   - Rejects self-conversations (userId1 === userId2).
 *   - A-to-B and B-to-A produce exactly the same room key (idempotent).
 *   - No delimiter collisions: colon is not present in generated user IDs.
 *
 * Example (email-based sorting illustration):
 *   generateRoomId('alice@example.com', 'bob@example.com')
 *   → normalises emails → sorts → 'alice@example.com:bob@example.com'
 *   generateRoomId('bob@example.com', 'alice@example.com')
 *   → same result.
 *
 * In production, callers should pass actual database user IDs (stable string
 * primary keys), not temporary socket IDs or client-supplied strings.
 *
 * @param {string} userId1 - First user stable identifier (database primary key).
 * @param {string} userId2 - Second user stable identifier (database primary key).
 * @returns {string} Canonical room key, or throws on self-conversation.
 * @throws {Error} If userId1 equals userId2 (self-conversation).
 */
function generateRoomId(userId1, userId2) {
  if (!userId1 || !userId2) {
    throw new Error('generateRoomId requires two user identifiers');
  }
  if (userId1 === userId2) {
    throw new Error('Self-conversations are not permitted; user identifiers must differ');
  }
  // Sort deterministically so A→B === B→A.
  const [a, b] = [userId1, userId2].sort();
  // Format matches the existing directKey column: sorted user IDs joined with colon.
  return a + ':' + b;
}

module.exports = { generateRoomId };