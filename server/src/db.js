// Async database adapter. Two backends, identical SQL everywhere else:
//  - Turso/libSQL when TURSO_DATABASE_URL + TURSO_AUTH_TOKEN are set. This is
//    what makes free Render viable: its disk is ephemeral, so accounts,
//    rooms and the playlist must live somewhere that survives restarts.
//    libSQL is SQLite-compatible, so schema/queries are unchanged.
//  - Local node:sqlite file otherwise (DATA_DIR env picks the folder,
//    default server/ as before). Zero accounts needed.
// Call sites: `await db.get(sql, ...args)` / `db.all` / `db.run`.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const dbMode =
  process.env.TURSO_DATABASE_URL && process.env.TURSO_AUTH_TOKEN ? "turso" : "local";

let localDb = null;
let tursoClient = null;

if (dbMode === "turso") {
  const { createClient } = await import("@libsql/client");
  tursoClient = createClient({
    url: process.env.TURSO_DATABASE_URL,
    authToken: process.env.TURSO_AUTH_TOKEN,
  });
} else {
  const { DatabaseSync } = await import("node:sqlite");
  const dataDir = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.join(__dirname, "..");
  fs.mkdirSync(dataDir, { recursive: true });
  localDb = new DatabaseSync(path.join(dataDir, "syncstream.db"));
  localDb.exec("PRAGMA journal_mode = WAL;");
  localDb.exec("PRAGMA foreign_keys = ON;");
}

// libSQL may return BigInt for integers; JSON.stringify throws on those.
function normalizeRow(row) {
  if (!row) return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = typeof v === "bigint" ? Number(v) : v;
  return out;
}

async function get(sql, ...args) {
  if (tursoClient) {
    const rs = await tursoClient.execute({ sql, args });
    return rs.rows[0] ? normalizeRow(rs.rows[0]) : undefined;
  }
  return normalizeRow(localDb.prepare(sql).get(...args));
}

async function all(sql, ...args) {
  if (tursoClient) {
    const rs = await tursoClient.execute({ sql, args });
    return rs.rows.map(normalizeRow);
  }
  return localDb.prepare(sql).all(...args).map(normalizeRow);
}

async function run(sql, ...args) {
  if (tursoClient) {
    const rs = await tursoClient.execute({ sql, args });
    return { changes: Number(rs.rowsAffected || 0) };
  }
  const info = localDb.prepare(sql).run(...args);
  return { changes: Number(info.changes || 0) };
}

async function exec(sql) {
  if (tursoClient) await tursoClient.executeMultiple(sql);
  else localDb.exec(sql);
}

export const db = { get, all, run, exec, mode: dbMode };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL, avatar_color TEXT NOT NULL DEFAULT '#8b5cf6',
  is_guest INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  host_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_public INTEGER NOT NULL DEFAULT 1, password_hash TEXT,
  is_locked INTEGER NOT NULL DEFAULT 0, current_video_id TEXT,
  playback_state TEXT NOT NULL DEFAULT '{"playing":false,"time":0,"updatedAt":0,"rate":1}',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member', banned INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL, PRIMARY KEY (room_id, user_id)
);
CREATE TABLE IF NOT EXISTS videos (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  original_name TEXT NOT NULL, stored_name TEXT NOT NULL,
  mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'upload', group_key TEXT, language TEXT,
  storage TEXT NOT NULL DEFAULT 'local', object_key TEXT, expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS subtitles (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  uploader_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_key TEXT NOT NULL, language TEXT,
  original_name TEXT NOT NULL, stored_name TEXT NOT NULL, format TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'local',
  storage TEXT NOT NULL DEFAULT 'local', object_key TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0, expires_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tv_sessions (
  code TEXT PRIMARY KEY, room_id TEXT, guest_user_id TEXT, token TEXT,
  status TEXT NOT NULL DEFAULT 'waiting', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pending_uploads (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, user_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'video', object_key TEXT NOT NULL,
  s3_upload_id TEXT NOT NULL, original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_videos_room ON videos(room_id);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id);
CREATE INDEX IF NOT EXISTS idx_members_room ON room_members(room_id);
CREATE INDEX IF NOT EXISTS idx_subtitles_room ON subtitles(room_id);
`;

// Columns added after the original release. SQLite has no ADD COLUMN
// IF NOT EXISTS, so "duplicate column" is treated as success — pre-v2 local
// DBs migrate cleanly, fresh DBs no-op.
const MIGRATIONS = [
  "ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE videos ADD COLUMN source TEXT NOT NULL DEFAULT 'upload'",
  "ALTER TABLE videos ADD COLUMN group_key TEXT",
  "ALTER TABLE videos ADD COLUMN language TEXT",
  "ALTER TABLE videos ADD COLUMN storage TEXT NOT NULL DEFAULT 'local'",
  "ALTER TABLE videos ADD COLUMN object_key TEXT",
  "ALTER TABLE videos ADD COLUMN expires_at INTEGER",
  "ALTER TABLE subtitles ADD COLUMN storage TEXT NOT NULL DEFAULT 'local'",
  "ALTER TABLE subtitles ADD COLUMN object_key TEXT",
  "ALTER TABLE subtitles ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE subtitles ADD COLUMN expires_at INTEGER",
];

async function init() {
  await exec(SCHEMA);
  for (const sql of MIGRATIONS) {
    try {
      await run(sql);
    } catch (err) {
      if (!/duplicate column|already exists/i.test(err.message || "")) throw err;
    }
  }
  await run("UPDATE videos SET group_key = id WHERE group_key IS NULL");
}

// Awaited by index.js before listening.
export const dbReady = init();
export default db;
