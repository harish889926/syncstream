import { Router } from "express";
import bcrypt from "bcryptjs";
import { nanoid } from "nanoid";
import db from "../db.js";
import { wrap } from "../lib/wrap.js";
import { signToken, requireAuth, verifyTokenString } from "../middleware/auth.js";

const router = Router();

const PALETTE = ["#8b5cf6", "#3b82f6", "#6366f1", "#a855f7", "#0ea5e9"];

function publicUser(u) {
  return { id: u.id, username: u.username, email: u.email, avatarColor: u.avatar_color };
}

function validEmail(e) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
}

router.post("/register", wrap(async (req, res) => {
  const { username, email, password } = req.body || {};

  if (!username || !email || !password) {
    return res.status(400).json({ error: "Username, email, and password are all required." });
  }
  if (username.length < 3 || username.length > 20 || !/^[a-zA-Z0-9_]+$/.test(username)) {
    return res.status(400).json({ error: "Username must be 3-20 characters (letters, numbers, underscore)." });
  }
  if (!validEmail(email)) {
    return res.status(400).json({ error: "Please enter a valid email address." });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: "Password must be at least 8 characters." });
  }

  const existing = await db.get("SELECT id FROM users WHERE username = ? OR email = ?", username, email);
  if (existing) {
    return res.status(409).json({ error: "That username or email is already taken." });
  }

  const id = nanoid(12);
  const passwordHash = bcrypt.hashSync(password, 12);
  const avatarColor = PALETTE[Math.floor(Math.random() * PALETTE.length)];

  await db.run("INSERT INTO users (id, username, email, password_hash, avatar_color, created_at) VALUES (?, ?, ?, ?, ?, ?)", id, username, email, passwordHash, avatarColor, Date.now());

  const user = { id, username, email, avatar_color: avatarColor };
  const token = signToken(user);
  res.status(201).json({ token, user: publicUser(user) });
}));

router.post("/login", wrap(async (req, res) => {
  const { identifier, password } = req.body || {};
  if (!identifier || !password) {
    return res.status(400).json({ error: "Username/email and password are required." });
  }

  const user = await db.get("SELECT * FROM users WHERE username = ? OR email = ?", identifier, identifier);

  if (!user || !bcrypt.compareSync(password, user.password_hash)) {
    return res.status(401).json({ error: "Incorrect credentials." });
  }

  const token = signToken(user);
  res.json({ token, user: publicUser(user) });
}));

router.get("/me", requireAuth, wrap(async (req, res) => {
  const user = await db.get("SELECT * FROM users WHERE id = ?", req.user.id);
  if (!user) return res.status(404).json({ error: "User not found." });
  res.json({ user: publicUser(user) });
}));

// Dev-mode "forgot password": since no email service is wired up, this issues
// a short-lived reset token directly in the response instead of emailing it.
// Swap this for a real email send (e.g. via Resend/SendGrid) before going live.
router.post("/forgot-password", wrap(async (req, res) => {
  const { email } = req.body || {};
  const user = await db.get("SELECT * FROM users WHERE email = ?", email);
  if (!user) {
    // Don't reveal whether the email exists.
    return res.json({ message: "If that email exists, a reset link has been generated." });
  }
  const resetToken = signToken(user);
  res.json({
    message: "Dev mode: no email is sent. Use this token with /api/auth/reset-password.",
    resetToken,
  });
}));

router.post("/reset-password", wrap(async (req, res) => {
  const { resetToken, newPassword } = req.body || {};
  if (!resetToken || !newPassword || newPassword.length < 8) {
    return res.status(400).json({ error: "Reset token and an 8+ character new password are required." });
  }
  let payload;
  try {
    payload = verifyTokenString(resetToken);
  } catch {
    return res.status(400).json({ error: "That reset token is invalid or expired." });
  }
  const passwordHash = bcrypt.hashSync(newPassword, 12);
  await db.run("UPDATE users SET password_hash = ? WHERE id = ?", passwordHash, payload.id);
  res.json({ message: "Password updated. You can now log in with your new password." });
}));

export default router;
