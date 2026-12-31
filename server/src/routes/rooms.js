import { Router } from "express";
import bcrypt from "bcryptjs";
import { nanoid, customAlphabet } from "nanoid";
import db from "../db.js";
import { wrap } from "../lib/wrap.js";
import { requireAuth } from "../middleware/auth.js";
import { LANGUAGE_LABELS } from "../lib/audioLanguage.js";

const router = Router();
const shortId = customAlphabet("ABCDEFGHJKMNPQRSTUVWXYZ23456789", 6);

function roomOut(room, memberCount) {
  return {
    id: room.id,
    name: room.name,
    hostId: room.host_id,
    isPublic: !!room.is_public,
    hasPassword: !!room.password_hash,
    isLocked: !!room.is_locked,
    currentVideoId: room.current_video_id,
    playbackState: JSON.parse(room.playback_state),
    memberCount: memberCount ?? 0,
    createdAt: room.created_at,
  };
}

async function memberCount(roomId) {
  return (await db.get("SELECT COUNT(*) c FROM room_members WHERE room_id = ? AND banned = 0", roomId)).c;
}

// List rooms the user is a member of, plus public rooms they can join.
router.get("/", requireAuth, wrap(async (req, res) => {
  const mine = await db.all(`SELECT r.* FROM rooms r
       JOIN room_members m ON m.room_id = r.id
       WHERE m.user_id = ? AND m.banned = 0
       ORDER BY r.created_at DESC`, req.user.id);

  const publicRooms = await db.all(`SELECT r.* FROM rooms r
       WHERE r.is_public = 1 AND r.id NOT IN (
         SELECT room_id FROM room_members WHERE user_id = ?
       )
       ORDER BY r.created_at DESC LIMIT 20`, req.user.id);

  res.json({
    myRooms: await Promise.all(mine.map(async (r) => roomOut(r, await memberCount(r.id)))),
    publicRooms: await Promise.all(publicRooms.map(async (r) => roomOut(r, await memberCount(r.id)))),
  });
}));

router.post("/", requireAuth, wrap(async (req, res) => {
  const { name, isPublic = true, password } = req.body || {};
  if (!name || name.trim().length < 2) {
    return res.status(400).json({ error: "Room name must be at least 2 characters." });
  }

  const id = shortId();
  const passwordHash = password ? bcrypt.hashSync(password, 10) : null;
  const now = Date.now();

  await db.run(`INSERT INTO rooms (id, name, host_id, is_public, password_hash, is_locked, playback_state, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`, id, name.trim(), req.user.id, isPublic ? 1 : 0, passwordHash, JSON.stringify({ playing: false, time: 0, updatedAt: now, rate: 1 }), now);

  await db.run("INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, 'host', ?)", id, req.user.id, now);

  const room = await db.get("SELECT * FROM rooms WHERE id = ?", id);
  res.status(201).json({ room: roomOut(room, 1) });
}));

router.post("/:id/join", requireAuth, wrap(async (req, res) => {
  const room = await db.get("SELECT * FROM rooms WHERE id = ?", req.params.id);
  if (!room) return res.status(404).json({ error: "Room not found." });
  if (room.is_locked && room.host_id !== req.user.id) {
    return res.status(403).json({ error: "This room is locked by the host." });
  }

  const existing = await db.get("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?", room.id, req.user.id);

  if (existing?.banned) {
    return res.status(403).json({ error: "You have been banned from this room." });
  }

  if (room.password_hash && !existing) {
    const { password } = req.body || {};
    if (!password || !bcrypt.compareSync(password, room.password_hash)) {
      return res.status(401).json({ error: "Incorrect room password." });
    }
  }

  if (!existing) {
    await db.run("INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", room.id, req.user.id, Date.now());
  }

  res.json({ room: roomOut(room, await memberCount(room.id)) });
}));

router.get("/:id", requireAuth, wrap(async (req, res) => {
  const room = await db.get("SELECT * FROM rooms WHERE id = ?", req.params.id);
  if (!room) return res.status(404).json({ error: "Room not found." });

  const membership = await db.get("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?", room.id, req.user.id);
  if (!membership || membership.banned) {
    return res.status(403).json({ error: "You don't have access to this room." });
  }

  const members = await db.all(`SELECT u.id, u.username, u.avatar_color, m.role FROM room_members m
       JOIN users u ON u.id = m.user_id WHERE m.room_id = ? AND m.banned = 0`, room.id);

  const videos = (await db.all("SELECT id, original_name, mime_type, size_bytes, created_at, source, group_key, language, storage, expires_at FROM videos WHERE room_id = ? ORDER BY created_at DESC", room.id))
    .map((v) => ({ ...v, language_label: v.language ? LANGUAGE_LABELS[v.language] || v.language : null }));

  const subtitles = (await db.all("SELECT id, group_key, language, original_name, format, source, storage, expires_at, created_at FROM subtitles WHERE room_id = ? ORDER BY created_at DESC", room.id))
    .map((s) => ({ ...s, language_label: s.language ? LANGUAGE_LABELS[s.language] || s.language : "Subtitles" }));

  const messages = (await db.all(`SELECT msg.id, msg.body, msg.created_at, u.username, u.avatar_color, u.id as user_id
       FROM messages msg JOIN users u ON u.id = msg.user_id
       WHERE msg.room_id = ? ORDER BY msg.created_at DESC LIMIT 100`, room.id))
    .reverse();

  res.json({
    room: roomOut(room, members.length),
    members,
    videos,
    subtitles,
    messages,
    myRole: membership.role,
  });
}));

export default router;
