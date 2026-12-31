// End-to-end smoke test in LOCAL mode: boots the real server on a test port
// with a temp DATA_DIR, then exercises health, auth, rooms, upload, playlist,
// range streaming, subtitles, and socket sync/reaction/buffering relays.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, "..");
const PORT = 4400 + Math.floor(Math.random() * 400);
const BASE = `http://127.0.0.1:${PORT}`;

let proc;
let tmpDir;
let hostToken;
let guestToken;
let roomId;
let videoId;

async function api(pathname, { method = "GET", token, body, form } = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  let data = {};
  try { data = JSON.parse(text); } catch { /* plain text endpoints */ }
  return { status: res.status, data, text, headers: res.headers };
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "syncstream-smoke-"));
  const env = {
    ...process.env,
    PORT: String(PORT),
    JWT_SECRET: "smoke-test-secret-at-least-32-chars-long!!",
    CLIENT_ORIGIN: "http://localhost:5173",
    DATA_DIR: tmpDir,
    UPLOAD_DIR: path.join(tmpDir, "uploads"),
    LOCAL_VIDEOS_DIR: path.join(tmpDir, "local-videos"),
  };
  // Force local mode regardless of the developer's shell env.
  for (const k of Object.keys(env)) {
    if (k.startsWith("R2_") || k.startsWith("TURSO_")) delete env[k];
  }
  proc = spawn(process.execPath, ["src/index.js"], { cwd: SERVER_DIR, env, stdio: ["ignore", "pipe", "pipe"] });
  proc.stderr.on("data", (d) => process.stderr.write(`[server] ${d}`));

  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      const r = await api("/api/health");
      if (r.status === 200 && r.data.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Server did not start in time");
});

after(() => {
  proc?.kill("SIGTERM");
  if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("health reports local modes", async () => {
  const r = await api("/api/health");
  assert.equal(r.status, 200);
  assert.equal(r.data.db, "local");
  assert.equal(r.data.storage, "local");
});

test("register + login + me", async () => {
  const reg = await api("/api/auth/register", {
    method: "POST",
    body: { username: "hostuser", email: "host@example.com", password: "password123" },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.data));
  hostToken = reg.data.token;

  const reg2 = await api("/api/auth/register", {
    method: "POST",
    body: { username: "guestuser", email: "guest@example.com", password: "password123" },
  });
  assert.equal(reg2.status, 201);
  guestToken = reg2.data.token;

  const login = await api("/api/auth/login", {
    method: "POST",
    body: { identifier: "hostuser", password: "password123" },
  });
  assert.equal(login.status, 200);
  assert.ok(login.data.token);

  const me = await api("/api/auth/me", { token: hostToken });
  assert.equal(me.data.user.username, "hostuser");
});

test("create room, guest joins, storage endpoint", async () => {
  const created = await api("/api/rooms", {
    method: "POST",
    token: hostToken,
    body: { name: "Smoke Room", isPublic: true },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  roomId = created.data.room.id;

  const joined = await api(`/api/rooms/${roomId}/join`, { method: "POST", token: guestToken, body: {} });
  assert.equal(joined.status, 200);

  const storage = await api(`/api/videos/${roomId}/storage`, { token: hostToken });
  assert.equal(storage.status, 200);
  assert.equal(storage.data.mode, "local");
  assert.equal(storage.data.retentionHours, 72);
});

test("upload small video, playlist lists it, range stream 206", async () => {
  const bytes = Buffer.alloc(200000, 7); // fake mp4 payload; server doesn't decode
  const form = new FormData();
  form.append("video", new Blob([bytes], { type: "video/mp4" }), "SmokeMovie.mp4");
  const up = await api(`/api/videos/${roomId}/upload`, { method: "POST", token: hostToken, form });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  videoId = up.data.video.id;
  assert.equal(up.data.video.storage, "local");

  const room = await api(`/api/rooms/${roomId}`, { token: guestToken });
  assert.equal(room.status, 200);
  assert.equal(room.data.videos.length, 1);
  assert.equal(room.data.videos[0].original_name, "SmokeMovie.mp4");

  const res = await fetch(`${BASE}/api/videos/${roomId}/${videoId}/stream?token=${hostToken}`, {
    headers: { Range: "bytes=1000-1999" },
  });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("content-range"), `bytes 1000-1999/${bytes.length}`);
  const chunk = Buffer.from(await res.arrayBuffer());
  assert.equal(chunk.length, 1000);

  const pb = await api(`/api/videos/${roomId}/${videoId}/playback-url`, { token: guestToken });
  assert.equal(pb.status, 200);
  assert.equal(pb.data.storage, "local");
  assert.ok(pb.data.url.includes("/stream"));
});

test("subtitle upload + VTT conversion fetch", async () => {
  const srt = "1\n00:00:01,000 --> 00:00:03,000\nHello smoke test\n";
  const form = new FormData();
  form.append("subtitle", new Blob([srt], { type: "text/plain" }), "SmokeMovie.eng.srt");
  const up = await api(`/api/videos/${roomId}/subtitles/upload`, { method: "POST", token: hostToken, form });
  assert.equal(up.status, 201, JSON.stringify(up.data));
  const subId = up.data.subtitle.id;

  const vtt = await api(`/api/videos/${roomId}/subtitles/${subId}/vtt`, { token: guestToken });
  assert.equal(vtt.status, 200);
  assert.ok(vtt.text.startsWith("WEBVTT"));
  assert.ok(vtt.text.includes("00:00:01.000 --> 00:00:03.000"));
  assert.ok(vtt.text.includes("Hello smoke test"));
});

test("socket join + playback sync relay + reaction + buffering + countdown", async () => {
  const host = io(BASE, { auth: { token: hostToken }, transports: ["websocket"] });
  const guest = io(BASE, { auth: { token: guestToken }, transports: ["websocket"] });
  try {
    await Promise.all([
      new Promise((r) => host.on("connect", r)),
      new Promise((r) => guest.on("connect", r)),
    ]);
    const guestSync = new Promise((r) => guest.on("playback:sync", (s) => s.playing && r(s)));
    host.emit("room:join", { roomId });
    guest.emit("room:join", { roomId });
    await new Promise((r) => setTimeout(r, 500));

    host.emit("playback:play", { time: 42 });
    const sync = await Promise.race([
      guestSync,
      new Promise((_, rej) => setTimeout(() => rej(new Error("no playback:sync relay")), 5000)),
    ]);
    assert.equal(sync.playing, true);
    assert.ok(Math.abs(sync.time - 42) < 2);

    const reactionP = new Promise((r) => guest.on("reaction", r));
    host.emit("reaction", { emoji: "🔥" });
    const reaction = await Promise.race([
      reactionP,
      new Promise((_, rej) => setTimeout(() => rej(new Error("no reaction relay")), 5000)),
    ]);
    assert.equal(reaction.emoji, "🔥");
    assert.equal(reaction.username, "hostuser");

    // Buffering: guest stalls -> room auto-pauses with waiting list;
    // guest ready -> room resumes.
    const bufferingP = new Promise((r) => host.on("playback:buffering", (b) => b.waiting.length && r(b)));
    guest.emit("playback:buffering", { buffering: true, time: 43 });
    const buffering = await Promise.race([
      bufferingP,
      new Promise((_, rej) => setTimeout(() => rej(new Error("no buffering relay")), 5000)),
    ]);
    assert.deepEqual(buffering.waiting, ["guestuser"]);
    assert.equal(buffering.autoPaused, true);

    const resumeP = new Promise((r) => host.on("playback:sync", (s) => s.playing && r(s)));
    guest.emit("playback:buffering", { buffering: false });
    const resumed = await Promise.race([
      resumeP,
      new Promise((_, rej) => setTimeout(() => rej(new Error("no resume after buffering")), 5000)),
    ]);
    assert.equal(resumed.playing, true);

    // Countdown: host starts, guest sees it, playback starts ~3s later.
    const countdownP = new Promise((r) => guest.on("playback:countdown", r));
    host.emit("playback:countdown", { time: 10 });
    const countdown = await Promise.race([
      countdownP,
      new Promise((_, rej) => setTimeout(() => rej(new Error("no countdown relay")), 5000)),
    ]);
    assert.ok(countdown.startsAt > Date.now());
    assert.equal(countdown.time, 10);
  } finally {
    host.disconnect();
    guest.disconnect();
  }
});
