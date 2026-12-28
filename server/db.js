// SQLite storage (built-in node:sqlite, so there is no database server to install).
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  cwd TEXT NOT NULL,
  permission_mode TEXT NOT NULL DEFAULT 'ask',
  created_at INTEGER NOT NULL,
  last_read_seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS members (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  joined_at INTEGER NOT NULL,
  left_at INTEGER,
  resume_id TEXT,
  delivered_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_id, agent_id)
);
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  sender TEXT NOT NULL,            -- 'user', 'system' or an agent id
  kind TEXT NOT NULL,              -- 'text' | 'system' | 'approval' | 'question'
  text TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}', -- JSON
  status TEXT NOT NULL DEFAULT 'done', -- 'streaming' | 'done' | 'failed' | 'interrupted'
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_room ON messages(room_id, seq);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

const toRoom = (r) => r && { id: r.id, name: r.name, cwd: r.cwd, permissionMode: r.permission_mode, createdAt: r.created_at, lastReadSeq: r.last_read_seq };
const toMember = (m) => ({ roomId: m.room_id, agentId: m.agent_id, joinedAt: m.joined_at, leftAt: m.left_at, resumeId: m.resume_id, deliveredSeq: m.delivered_seq, model: m.model ?? null, effort: m.effort ?? null });
const toMessage = (m) => m && { seq: m.seq, roomId: m.room_id, sender: m.sender, kind: m.kind, text: m.text, meta: JSON.parse(m.meta), status: m.status, createdAt: m.created_at };

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  // Added after the first release: which model and how much reasoning each AI uses in each room (NULL = the AI's own setting).
  const memberColumns = new Set(db.prepare('PRAGMA table_info(members)').all().map((c) => c.name));
  for (const column of ['model', 'effort']) if (!memberColumns.has(column)) db.exec(`ALTER TABLE members ADD COLUMN ${column} TEXT`);
  const q = (sql) => db.prepare(sql);

  // Work that was in flight when the program last closed can no longer finish.
  q("UPDATE messages SET status = 'interrupted' WHERE status = 'streaming'").run();
  for (const row of q("SELECT seq, meta FROM messages WHERE kind IN ('approval', 'question') AND json_extract(meta, '$.state') = 'pending'").all()) {
    q('UPDATE messages SET meta = ? WHERE seq = ?').run(JSON.stringify({ ...JSON.parse(row.meta), state: 'expired' }), row.seq);
  }

  const api = {
    close: () => db.close(),

    listRooms() {
      return q('SELECT * FROM rooms ORDER BY COALESCE((SELECT MAX(seq) FROM messages WHERE room_id = rooms.id), 0) DESC, created_at DESC').all().map(toRoom);
    },
    getRoom: (id) => toRoom(q('SELECT * FROM rooms WHERE id = ?').get(id)),
    createRoom({ name, cwd, permissionMode }) {
      const id = randomUUID();
      q('INSERT INTO rooms (id, name, cwd, permission_mode, created_at) VALUES (?, ?, ?, ?, ?)').run(id, name, cwd, permissionMode, Date.now());
      return api.getRoom(id);
    },
    updateRoom(id, { name, cwd, permissionMode, lastReadSeq }) {
      const cur = api.getRoom(id);
      if (!cur) return null;
      q('UPDATE rooms SET name = ?, cwd = ?, permission_mode = ?, last_read_seq = ? WHERE id = ?')
        .run(name ?? cur.name, cwd ?? cur.cwd, permissionMode ?? cur.permissionMode, lastReadSeq ?? cur.lastReadSeq, id);
      return api.getRoom(id);
    },
    deleteRoom: (id) => q('DELETE FROM rooms WHERE id = ?').run(id).changes > 0,

    /** Everyone who was ever in the room; `leftAt` is null for current members. */
    listMembers: (roomId) => q('SELECT * FROM members WHERE room_id = ? ORDER BY joined_at, agent_id').all(roomId).map(toMember),
    activeMembers: (roomId) => api.listMembers(roomId).filter((m) => m.leftAt == null),
    /** Adds a member, or brings back one who left. Returns false if already in. */
    joinMember(roomId, agentId) {
      const cur = q('SELECT * FROM members WHERE room_id = ? AND agent_id = ?').get(roomId, agentId);
      if (cur && cur.left_at == null) return false;
      if (cur) q('UPDATE members SET left_at = NULL, joined_at = ? WHERE room_id = ? AND agent_id = ?').run(Date.now(), roomId, agentId);
      else q('INSERT INTO members (room_id, agent_id, joined_at) VALUES (?, ?, ?)').run(roomId, agentId, Date.now());
      return true;
    },
    // Leaving ends that AI's own session: if it is invited back it starts fresh and reads the recent conversation.
    // This is also the way out when an AI's saved session can no longer be resumed.
    leaveMember: (roomId, agentId) => q('UPDATE members SET left_at = ?, resume_id = NULL, delivered_seq = 0 WHERE room_id = ? AND agent_id = ? AND left_at IS NULL').run(Date.now(), roomId, agentId).changes > 0,
    setMemberSession(roomId, agentId, resumeId) {
      q('UPDATE members SET resume_id = ? WHERE room_id = ? AND agent_id = ?').run(resumeId, roomId, agentId);
    },
    setMemberModel(roomId, agentId, { model, effort }) {
      q('UPDATE members SET model = ?, effort = ? WHERE room_id = ? AND agent_id = ?').run(model ?? null, effort ?? null, roomId, agentId);
    },
    setMemberDelivered(roomId, agentId, seq) {
      q('UPDATE members SET delivered_seq = MAX(delivered_seq, ?) WHERE room_id = ? AND agent_id = ?').run(seq, roomId, agentId);
    },

    addMessage({ roomId, sender, kind = 'text', text = '', meta = {}, status = 'done' }) {
      const r = q('INSERT INTO messages (room_id, sender, kind, text, meta, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(roomId, sender, kind, text, JSON.stringify(meta), status, Date.now());
      return api.getMessage(Number(r.lastInsertRowid));
    },
    getMessage: (seq) => toMessage(q('SELECT * FROM messages WHERE seq = ?').get(seq)),
    updateMessage(seq, { text, meta, status }) {
      const cur = api.getMessage(seq);
      if (!cur) return null;
      q('UPDATE messages SET text = ?, meta = ?, status = ? WHERE seq = ?').run(text ?? cur.text, JSON.stringify(meta ?? cur.meta), status ?? cur.status, seq);
      return api.getMessage(seq);
    },
    deleteMessage: (seq) => q('DELETE FROM messages WHERE seq = ?').run(seq).changes > 0,
    /** Newest `limit` messages older than `before` (a seq), returned oldest first. */
    listMessages(roomId, { before = Number.MAX_SAFE_INTEGER, limit = 80 } = {}) {
      return q('SELECT * FROM messages WHERE room_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?').all(roomId, before, limit).map(toMessage).reverse();
    },
    messagesAfter: (roomId, seq) => q('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq').all(roomId, seq).map(toMessage),
    lastMessage: (roomId) => toMessage(q("SELECT * FROM messages WHERE room_id = ? AND kind IN ('text', 'approval', 'question') ORDER BY seq DESC LIMIT 1").get(roomId)),
    maxSeq: (roomId) => q('SELECT COALESCE(MAX(seq), 0) AS s FROM messages WHERE room_id = ?').get(roomId).s,
    unreadCount: (roomId, afterSeq) => q("SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND seq > ? AND sender NOT IN ('user', 'system')").get(roomId, afterSeq).n,

    getSetting(key, fallback = null) {
      const row = q('SELECT value FROM settings WHERE key = ?').get(key);
      return row ? JSON.parse(row.value) : fallback;
    },
    setSetting(key, value) {
      q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
    },
  };
  return api;
}
