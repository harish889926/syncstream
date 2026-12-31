import { Router } from "express";
import { customAlphabet, nanoid } from "nanoid";
import bcrypt from "bcryptjs";
import db from "../db.js";
import { wrap } from "../lib/wrap.js";
import { requireAuth, signToken } from "../middleware/auth.js";

const router = Router();

// Avoids visually ambiguous characters (0/O, 1/I/L) since this gets read off
// a TV screen from across the room.
const genCode = customAlphabet("ABCDEFGHJKMNPQRSTUVWXYZ23456789", 6);
const CODE_TTL_MS = 10 * 60 * 1000; // 10 minutes to complete pairing
const ADJECTIVES = ["Cozy", "Sunny", "Rainy", "Comfy", "Quiet", "Bright", "Lazy", "Cheerful"];

function isExpired(row) {
  return Date.now() - row.created_at > CODE_TTL_MS;
}

// Step 1 — the TV, with no account and nothing typed, asks for a fresh code
// to display. No auth: there's nothing to authenticate yet, that's the point.
router.post("/start", wrap(async (req, res) => {
  await db.run("DELETE FROM tv_sessions WHERE created_at < ?", Date.now() - CODE_TTL_MS);
  const code = genCode();
  await db.run("INSERT INTO tv_sessions (code, status, created_at) VALUES (?, 'waiting', ?)", code, Date.now());
  res.json({ code, expiresInSeconds: CODE_TTL_MS / 1000 });
}));

// Step 2 — the TV polls this every couple of seconds.
router.get("/status/:code", wrap(async (req, res) => {
  const row = await db.get("SELECT * FROM tv_sessions WHERE code = ?", req.params.code.toUpperCase());
  if (!row || isExpired(row)) return res.json({ status: "expired" });
  if (row.status === "active") return res.json({ status: "active", token: row.token, roomId: row.room_id });
  res.json({ status: "waiting" });
}));

// Step 3 — someone already signed in enters the code shown on the TV to link
// it to the room they're in. Creates a lightweight guest member (no email,
// unusable password) with the same permissions as any other member.
router.post("/activate", requireAuth, wrap(async (req, res) => {
  const { code, roomId } = req.body || {};
  if (!code || !roomId) return res.status(400).json({ error: "Code and room are required." });

  const session = await db.get("SELECT * FROM tv_sessions WHERE code = ?", String(code).toUpperCase());
  if (!session || isExpired(session)) {
    return res.status(404).json({ error: "That code has expired. Refresh the code on the TV and try again." });
  }
  if (session.status === "active") return res.status(409).json({ error: "That code has already been used." });

  const membership = await db.get("SELECT * FROM room_members WHERE room_id = ? AND user_id = ? AND banned = 0", roomId, req.user.id);
  if (!membership) return res.status(403).json({ error: "You don't have access to this room." });

  const guestId = nanoid(12);
  const guestUsername = `${ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)]}TV${genCode().slice(0, 4)}`;
  const placeholderEmail = `${guestId}@tv.local.invalid`;
  const now = Date.now();

  await db.run("INSERT INTO users (id, username, email, password_hash, avatar_color, created_at, is_guest) VALUES (?, ?, ?, ?, ?, ?, 1)", guestId, guestUsername, placeholderEmail, bcrypt.hashSync(nanoid(32), 10), "#3b82f6", now);
  await db.run("INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)", roomId, guestId, now);

  const token = signToken({ id: guestId, username: guestUsername, email: placeholderEmail });
  await db.run("UPDATE tv_sessions SET status = 'active', room_id = ?, guest_user_id = ?, token = ? WHERE code = ?", roomId, guestId, token, session.code);
  res.json({ message: `Connected as ${guestUsername}.` });
}));

export default router;
