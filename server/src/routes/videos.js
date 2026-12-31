import { Router } from "express";
import multer from "multer";
import fs from "fs";
import path from "path";
import { nanoid } from "nanoid";
import db from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { emitToRoom } from "../realtime.js";
import { wrap } from "../lib/wrap.js";
import { detectLanguageVariant, LANGUAGE_LABELS } from "../lib/audioLanguage.js";
import { srtToVtt, shiftVtt, decodeSubtitleBuffer } from "../lib/subtitles.js";
import {
  UPLOAD_DIR, LOCAL_DIR, EXT_MIME, SUBTITLE_EXTS, ALLOWED_MIME,
  storageMode, isCloudStorage, validateVideoUpload, validateSubtitleUpload,
  makeObjectKey, planParts, createMultipartUpload, presignPartUrls,
  completeMultipartUpload, abortMultipartUpload, headObject, deleteObject,
  putObject, getObjectBuffer, presignGetUrl, expiresAtFromNow, retentionHours,
  maxUploadBytes,
} from "../lib/storage.js";

const uploadSubtitle = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => cb(null, `${nanoid(16)}${path.extname(file.originalname) || ""}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!SUBTITLE_EXTS[path.extname(file.originalname).toLowerCase()]) {
      return cb(new Error("Unsupported subtitle format. Use .srt or .vtt."));
    }
    cb(null, true);
  },
});

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => cb(null, `${nanoid(16)}${path.extname(file.originalname) || ""}`),
  }),
  limits: { fileSize: maxUploadBytes() },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!EXT_MIME[ext] || (file.mimetype && file.mimetype !== "application/octet-stream" && !ALLOWED_MIME.has(file.mimetype))) {
      return cb(new Error("Unsupported video format. Use MP4, MKV, AVI, MOV, or WEBM."));
    }
    cb(null, true);
  },
});

async function assertMember(roomId, userId) {
  return db.get("SELECT * FROM room_members WHERE room_id = ? AND user_id = ? AND banned = 0", roomId, userId);
}
async function getRoom(roomId) {
  return db.get("SELECT * FROM rooms WHERE id = ?", roomId);
}

export async function currentVideoList(roomId) {
  const rows = await db.all(
    "SELECT id, original_name, mime_type, size_bytes, created_at, source, group_key, language, storage, expires_at FROM videos WHERE room_id = ? ORDER BY created_at DESC",
    roomId
  );
  return rows.map((v) => ({ ...v, language_label: v.language ? LANGUAGE_LABELS[v.language] || v.language : null }));
}

export async function currentSubtitleList(roomId) {
  const rows = await db.all(
    "SELECT id, group_key, language, original_name, format, source, storage, expires_at, created_at FROM subtitles WHERE room_id = ? ORDER BY created_at DESC",
    roomId
  );
  return rows.map((s) => ({ ...s, language_label: s.language ? LANGUAGE_LABELS[s.language] || s.language : "Subtitles" }));
}

async function requireHostRoom(req, res) {
  const room = await getRoom(req.params.roomId);
  if (!room) {
    res.status(404).json({ error: "Room not found." });
    return null;
  }
  if (room.host_id !== req.user.id) {
    res.status(403).json({ error: "Only the host can do that." });
    return null;
  }
  return room;
}

const router = Router();

// --- Storage info for the UI meter ---
// Aggregate only (no filenames), member-only. `usedBytes` is global across
// rooms because that's what counts against the R2 free tier.
router.get("/:roomId/storage", requireAuth, wrap(async (req, res) => {
  const room = await getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found." });
  if (!(await assertMember(room.id, req.user.id))) return res.status(403).json({ error: "You don't have access to this room." });

  const cloud = await db.get(
    `SELECT COALESCE(SUM(size_bytes),0) bytes, COUNT(*) n FROM (
       SELECT size_bytes FROM videos WHERE storage = 'r2'
       UNION ALL SELECT size_bytes FROM subtitles WHERE storage = 'r2')`
  );
  const roomCloud = await db.get(
    "SELECT COALESCE(SUM(size_bytes),0) bytes, COUNT(*) n FROM videos WHERE room_id = ? AND storage = 'r2'",
    room.id
  );
  res.json({
    mode: storageMode(),
    usedBytes: cloud.bytes,
    fileCount: cloud.n,
    roomBytes: roomCloud.bytes,
    roomFileCount: roomCloud.n,
    quotaBytes: (Number(process.env.R2_FREE_QUOTA_GB) || 10) * 1024 * 1024 * 1024,
    retentionHours: retentionHours(),
    maxUploadBytes: maxUploadBytes(),
  });
}));

// --- Direct-to-R2 multipart upload (cloud mode) ---
// Step 1: host asks to upload; server validates, picks the object key,
// creates the multipart upload, and records a pending row.
router.post("/:roomId/upload/init", requireAuth, wrap(async (req, res) => {
  const room = await requireHostRoom(req, res);
  if (!room) return;
  if (!isCloudStorage()) {
    return res.json({ mode: "local" }); // client falls back to the disk upload below
  }
  const { filename, contentType, sizeBytes } = req.body || {};
  const check = validateVideoUpload({ filename, contentType, sizeBytes });
  if (!check.ok) return res.status(400).json({ error: check.error });

  const objectKey = makeObjectKey("video", room.id, check.ext);
  let s3UploadId;
  try {
    s3UploadId = await createMultipartUpload(objectKey, check.mimeType);
  } catch (err) {
    console.error("R2 createMultipartUpload failed:", err.message);
    return res.status(502).json({ error: "Cloud storage is unreachable. Check the R2 configuration." });
  }
  const sessionId = nanoid(16);
  await db.run(
    `INSERT INTO pending_uploads (id, room_id, user_id, kind, object_key, s3_upload_id, original_name, mime_type, size_bytes, created_at)
     VALUES (?, ?, ?, 'video', ?, ?, ?, ?, ?, ?)`,
    sessionId, room.id, req.user.id, objectKey, s3UploadId,
    path.basename(String(filename)).slice(0, 300), check.mimeType, check.sizeBytes, Date.now()
  );
  const { partSize, partCount } = planParts(check.sizeBytes);
  res.status(201).json({ mode: "r2", sessionId, partSize, partCount });
}));

async function loadPending(req, res) {
  const pending = await db.get(
    "SELECT * FROM pending_uploads WHERE id = ? AND room_id = ?",
    req.params.sessionId, req.params.roomId
  );
  if (!pending) {
    res.status(404).json({ error: "Upload session not found (it may have expired)." });
    return null;
  }
  if (pending.user_id !== req.user.id) {
    res.status(403).json({ error: "This upload belongs to someone else." });
    return null;
  }
  return pending;
}

// Step 2: presigned URLs for a batch of parts (requested as needed, so a
// multi-hour upload can refresh URLs instead of holding 500 expiring ones).
router.post("/:roomId/upload/:sessionId/parts", requireAuth, wrap(async (req, res) => {
  const pending = await loadPending(req, res);
  if (!pending) return;
  const { partCount } = planParts(pending.size_bytes);
  const requested = Array.isArray(req.body?.partNumbers) ? req.body.partNumbers : [];
  const partNumbers = [...new Set(requested.map(Number))].filter(
    (n) => Number.isInteger(n) && n >= 1 && n <= partCount
  );
  if (!partNumbers.length || partNumbers.length > 100) {
    return res.status(400).json({ error: "Provide 1-100 valid part numbers." });
  }
  const parts = await presignPartUrls(pending.object_key, pending.s3_upload_id, partNumbers);
  res.json({ parts });
}));

// Step 3: complete. The object is verified with HeadObject (actual size must
// match what was declared at init) before any video row is registered.
router.post("/:roomId/upload/:sessionId/complete", requireAuth, wrap(async (req, res) => {
  const room = await requireHostRoom(req, res);
  if (!room) return;
  const pending = await loadPending(req, res);
  if (!pending) return;
  const parts = Array.isArray(req.body?.parts) ? req.body.parts : [];
  const { partCount } = planParts(pending.size_bytes);
  const clean = parts
    .map((p) => ({ partNumber: Number(p.partNumber), etag: String(p.etag || "") }))
    .filter((p) => Number.isInteger(p.partNumber) && p.partNumber >= 1 && p.partNumber <= partCount && p.etag);
  if (clean.length !== partCount) {
    return res.status(400).json({ error: `Expected ${partCount} uploaded parts, got ${clean.length}.` });
  }

  try {
    await completeMultipartUpload(pending.object_key, pending.s3_upload_id, clean);
    const head = await headObject(pending.object_key);
    if (head.sizeBytes !== pending.size_bytes) {
      await deleteObject(pending.object_key).catch(() => {});
      await db.run("DELETE FROM pending_uploads WHERE id = ?", pending.id);
      return res.status(400).json({ error: "Uploaded file size doesn't match. Please upload again." });
    }
  } catch (err) {
    console.error("R2 complete upload failed:", err.message);
    return res.status(502).json({ error: "Cloud storage failed to finish the upload. Please try again." });
  }

  const id = nanoid(12);
  const variant = detectLanguageVariant(pending.original_name);
  const groupKey = variant?.groupKey || id;
  const language = variant?.language || null;
  const expiresAt = expiresAtFromNow();
  await db.run(
    `INSERT INTO videos (id, room_id, uploader_id, original_name, stored_name, mime_type, size_bytes, created_at, source, group_key, language, storage, object_key, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'upload', ?, ?, 'r2', ?, ?)`,
    id, room.id, req.user.id, pending.original_name, pending.object_key, pending.mime_type,
    pending.size_bytes, Date.now(), groupKey, language, pending.object_key, expiresAt
  );
  await db.run("DELETE FROM pending_uploads WHERE id = ?", pending.id);

  const video = (await currentVideoList(room.id)).find((v) => v.id === id);
  emitToRoom(room.id, "videos:changed", { videos: await currentVideoList(room.id) });
  res.status(201).json({ video });
}));

router.post("/:roomId/upload/:sessionId/abort", requireAuth, wrap(async (req, res) => {
  const pending = await loadPending(req, res);
  if (!pending) return;
  try {
    await abortMultipartUpload(pending.object_key, pending.s3_upload_id);
  } catch {
    /* already aborted/gone — still drop the pending row */
  }
  await db.run("DELETE FROM pending_uploads WHERE id = ?", pending.id);
  res.json({ message: "Upload cancelled." });
}));

// --- Local-disk upload (local mode, unchanged behavior) ---
// In cloud mode this refuses: the Render disk is ephemeral, so accepting the
// file here would silently lose it. The client uses direct-to-R2 instead.
router.post(
  "/:roomId/upload",
  requireAuth,
  (req, res, next) => {
    if (isCloudStorage()) {
      return res.status(409).json({ error: "Cloud mode: uploads go directly to cloud storage. Refresh the page and try again." });
    }
    next();
  },
  upload.single("video"),
  wrap(async (req, res) => {
    const room = await getRoom(req.params.roomId);
    if (!room) {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(404).json({ error: "Room not found." });
    }
    if (room.host_id !== req.user.id) {
      if (req.file) fs.unlink(req.file.path, () => {});
      return res.status(403).json({ error: "Only the host can upload videos." });
    }
    if (!req.file) return res.status(400).json({ error: "No video file received." });

    const id = nanoid(12);
    const variant = detectLanguageVariant(req.file.originalname);
    const groupKey = variant?.groupKey || id;
    const language = variant?.language || null;
    const mimeType = EXT_MIME[path.extname(req.file.originalname).toLowerCase()] || req.file.mimetype;

    await db.run(
      `INSERT INTO videos (id, room_id, uploader_id, original_name, stored_name, mime_type, size_bytes, created_at, source, group_key, language, storage)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'upload', ?, ?, 'local')`,
      id, room.id, req.user.id, req.file.originalname, req.file.filename, mimeType, req.file.size, Date.now(), groupKey, language
    );

    const video = (await currentVideoList(room.id)).find((v) => v.id === id);
    emitToRoom(room.id, "videos:changed", { videos: await currentVideoList(room.id) });
    res.status(201).json({ video });
  })
);

// Register files already sitting in the local-videos folder (host only).
// No upload, no size limit. Re-running is safe: already-registered files are
// skipped. (In cloud mode the folder is on the ephemeral backend disk, so
// this simply finds nothing — the UI hides the button there.)
router.post("/:roomId/scan", requireAuth, wrap(async (req, res) => {
  const room = await requireHostRoom(req, res);
  if (!room) return;

  let allFiles = [];
  try {
    allFiles = fs.readdirSync(LOCAL_DIR);
  } catch {
    allFiles = [];
  }
  const videoFiles = allFiles.filter((f) => EXT_MIME[path.extname(f).toLowerCase()]);
  const subtitleFiles = allFiles.filter((f) => SUBTITLE_EXTS[path.extname(f).toLowerCase()]);
  const already = new Set(
    (await db.all("SELECT stored_name FROM videos WHERE room_id = ? AND source = 'local'", room.id)).map((v) => v.stored_name)
  );
  const alreadySubs = new Set(
    (await db.all("SELECT stored_name FROM subtitles WHERE room_id = ? AND source = 'local'", room.id)).map((s) => s.stored_name)
  );

  const added = [];
  for (const filename of videoFiles) {
    if (already.has(filename)) continue;
    const filePath = path.join(LOCAL_DIR, filename);
    let stat;
    try {
      stat = fs.statSync(filePath);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    const id = nanoid(12);
    const mimeType = EXT_MIME[path.extname(filename).toLowerCase()];
    const variant = detectLanguageVariant(filename);
    const groupKey = variant?.groupKey || id;
    const language = variant?.language || null;

    await db.run(
      `INSERT INTO videos (id, room_id, uploader_id, original_name, stored_name, mime_type, size_bytes, created_at, source, group_key, language, storage)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'local', ?, ?, 'local')`,
      id, room.id, req.user.id, filename, filename, mimeType, stat.size, Date.now(), groupKey, language
    );
    added.push({
      id, original_name: filename, mime_type: mimeType, size_bytes: stat.size,
      created_at: Date.now(), source: "local", storage: "local", expires_at: null,
      group_key: groupKey, language,
      language_label: language ? LANGUAGE_LABELS[language] || language : null,
    });
  }

  const addedSubtitles = [];
  for (const filename of subtitleFiles) {
    if (alreadySubs.has(filename)) continue;
    let stat;
    try {
      stat = fs.statSync(path.join(LOCAL_DIR, filename));
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    const id = nanoid(12);
    const format = SUBTITLE_EXTS[path.extname(filename).toLowerCase()];
    const variant = detectLanguageVariant(filename);
    const groupKey = variant?.groupKey || filename.replace(/\.[^.]+$/, "");
    const language = variant?.language || null;

    await db.run(
      `INSERT INTO subtitles (id, room_id, uploader_id, group_key, language, original_name, stored_name, format, source, storage, size_bytes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'local', 'local', ?, ?)`,
      id, room.id, req.user.id, groupKey, language, filename, filename, format, stat.size, Date.now()
    );
    addedSubtitles.push({
      id, group_key: groupKey, language,
      language_label: language ? LANGUAGE_LABELS[language] || language : "Subtitles",
      original_name: filename, format, source: "local", storage: "local", expires_at: null,
      created_at: Date.now(),
    });
  }

  const parts = [];
  if (added.length) parts.push(`${added.length} video(s)`);
  if (addedSubtitles.length) parts.push(`${addedSubtitles.length} subtitle(s)`);
  res.json({
    added,
    addedSubtitles,
    message: parts.length ? `Added ${parts.join(" and ")}.` : "No new files found in local-videos.",
  });
  if (added.length) emitToRoom(room.id, "videos:changed", { videos: await currentVideoList(room.id) });
  if (addedSubtitles.length) emitToRoom(room.id, "subtitles:changed", { subtitles: await currentSubtitleList(room.id) });
}));

router.delete("/:roomId/:videoId", requireAuth, wrap(async (req, res) => {
  const room = await requireHostRoom(req, res);
  if (!room) return;
  const video = await db.get("SELECT * FROM videos WHERE id = ? AND room_id = ?", req.params.videoId, room.id);
  if (!video) return res.status(404).json({ error: "Video not found." });

  // Cloud object: delete it. Browser upload on disk: delete the file.
  // Local-library file: never touch it, only drop this room's reference.
  if (video.storage === "r2" && video.object_key) {
    try {
      await deleteObject(video.object_key);
    } catch (err) {
      console.error("Failed to delete R2 object:", err.message);
    }
  } else if (video.source !== "local") {
    fs.unlink(path.join(UPLOAD_DIR, video.stored_name), () => {});
  }
  await db.run("DELETE FROM videos WHERE id = ?", video.id);
  if (room.current_video_id === video.id) {
    await db.run("UPDATE rooms SET current_video_id = NULL WHERE id = ?", room.id);
  }
  emitToRoom(room.id, "videos:changed", { videos: await currentVideoList(room.id) });
  res.json({ message: "Video deleted." });
}));

// Playback URL issuance. Membership is checked here (with the normal auth
// header); the returned URL is then handed to <video>, which can't send
// headers. Cloud rows get a short-lived presigned R2 URL (streaming bypasses
// this server entirely); local rows get the range-stream endpoint with the
// JWT as a query param, as before.
router.get("/:roomId/:videoId/playback-url", requireAuth, wrap(async (req, res) => {
  const room = await getRoom(req.params.roomId);
  if (!room) return res.status(404).json({ error: "Room not found." });
  if (!(await assertMember(room.id, req.user.id))) return res.status(403).json({ error: "You don't have access to this room." });
  const video = await db.get("SELECT * FROM videos WHERE id = ? AND room_id = ?", req.params.videoId, room.id);
  if (!video) return res.status(404).json({ error: "Video not found." });

  if (video.storage === "r2" && video.object_key) {
    const { url, expiresAt } = await presignGetUrl(video.object_key);
    return res.json({ url, expiresAt, storage: "r2" });
  }
  const token = req.headers.authorization?.slice(7) || req.query.token || "";
  res.json({
    url: `/api/videos/${room.id}/${video.id}/stream?token=${encodeURIComponent(token)}`,
    expiresAt: null,
    storage: "local",
    relative: true,
  });
}));

// Range-request streaming for local files. Cloud rows redirect to a presigned
// R2 URL (kept working for old links / TV guests); the client normally uses
// /playback-url so the redirect hop is avoided.
router.get("/:roomId/:videoId/stream", requireAuth, wrap(async (req, res) => {
  const room = await getRoom(req.params.roomId);
  if (!room) return res.status(404).end();
  if (!(await assertMember(room.id, req.user.id))) return res.status(403).end();

  const video = await db.get("SELECT * FROM videos WHERE id = ? AND room_id = ?", req.params.videoId, room.id);
  if (!video) return res.status(404).end();

  if (video.storage === "r2" && video.object_key) {
    const { url } = await presignGetUrl(video.object_key);
    return res.redirect(302, url);
  }

  const filePath = path.join(video.source === "local" ? LOCAL_DIR : UPLOAD_DIR, video.stored_name);
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    return res.status(404).end();
  }
  const size = stat.size;

  let start = 0;
  let end = size - 1;
  let status = 200;

  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!m || (m[1] === "" && m[2] === "")) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      return res.end();
    }
    if (m[1] === "") {
      start = Math.max(0, size - parseInt(m[2], 10));
    } else {
      start = parseInt(m[1], 10);
      if (m[2] !== "") end = Math.min(parseInt(m[2], 10), size - 1);
    }
    if (start >= size || start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      return res.end();
    }
    status = 206;
  }

  const headers = {
    "Accept-Ranges": "bytes",
    "Content-Type": video.mime_type,
    "Content-Length": end - start + 1,
    "Cache-Control": "private, max-age=3600",
    "Last-Modified": stat.mtime.toUTCString(),
    ETag: `W/"${size}-${Math.floor(stat.mtimeMs)}"`,
  };
  if (status === 206) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
  res.writeHead(status, headers);

  const stream = fs.createReadStream(filePath, { start, end, highWaterMark: 512 * 1024 });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}));

// Subtitle upload (host only). Small text file, so in cloud mode it lands on
// the temp disk briefly and is then put into R2 by the server — unlike
// movies, there's no bandwidth reason to make the browser do it directly.
router.post("/:roomId/subtitles/upload", requireAuth, uploadSubtitle.single("subtitle"), wrap(async (req, res) => {
  const room = await getRoom(req.params.roomId);
  if (!room) {
    if (req.file) fs.unlink(req.file.path, () => {});
    return res.status(404).json({ error: "Room not found." });
  }
  if (room.host_id !== req.user.id) {
    if (req.file) fs.unlink(req.file.path, () => {});
    return res.status(403).json({ error: "Only the host can upload subtitles." });
  }
  if (!req.file) return res.status(400).json({ error: "No subtitle file received." });

  const check = validateSubtitleUpload({ filename: req.file.originalname, sizeBytes: req.file.size });
  if (!check.ok) {
    fs.unlink(req.file.path, () => {});
    return res.status(400).json({ error: check.error });
  }

  const id = nanoid(12);
  const format = check.format;
  const variant = detectLanguageVariant(req.file.originalname);
  const groupKey = variant?.groupKey || req.file.originalname.replace(/\.[^.]+$/, "");
  const language = variant?.language || null;

  let storage = "local";
  let objectKey = null;
  let storedName = req.file.filename;
  let expiresAt = null;
  if (isCloudStorage()) {
    objectKey = makeObjectKey("subtitle", room.id, check.ext);
    try {
      await putObject(objectKey, fs.readFileSync(req.file.path), "text/plain; charset=utf-8");
    } catch (err) {
      fs.unlink(req.file.path, () => {});
      console.error("R2 subtitle put failed:", err.message);
      return res.status(502).json({ error: "Cloud storage is unreachable. Check the R2 configuration." });
    }
    fs.unlink(req.file.path, () => {});
    storage = "r2";
    storedName = objectKey;
    expiresAt = expiresAtFromNow();
  }

  await db.run(
    `INSERT INTO subtitles (id, room_id, uploader_id, group_key, language, original_name, stored_name, format, source, storage, object_key, size_bytes, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'upload', ?, ?, ?, ?, ?)`,
    id, room.id, req.user.id, groupKey, language, req.file.originalname, storedName, format,
    storage, objectKey, req.file.size, expiresAt, Date.now()
  );

  emitToRoom(room.id, "subtitles:changed", { subtitles: await currentSubtitleList(room.id) });
  res.status(201).json({
    subtitle: {
      id, group_key: groupKey, language,
      language_label: language ? LANGUAGE_LABELS[language] || language : "Subtitles",
      original_name: req.file.originalname, format, source: "upload", storage, expires_at: expiresAt,
    },
  });
}));

router.delete("/:roomId/subtitles/:subtitleId", requireAuth, wrap(async (req, res) => {
  const room = await requireHostRoom(req, res);
  if (!room) return;
  const sub = await db.get("SELECT * FROM subtitles WHERE id = ? AND room_id = ?", req.params.subtitleId, room.id);
  if (!sub) return res.status(404).json({ error: "Subtitle not found." });

  if (sub.storage === "r2" && sub.object_key) {
    try {
      await deleteObject(sub.object_key);
    } catch (err) {
      console.error("Failed to delete R2 subtitle:", err.message);
    }
  } else if (sub.source !== "local") {
    fs.unlink(path.join(UPLOAD_DIR, sub.stored_name), () => {});
  }
  await db.run("DELETE FROM subtitles WHERE id = ?", sub.id);
  emitToRoom(room.id, "subtitles:changed", { subtitles: await currentSubtitleList(room.id) });
  res.json({ message: "Subtitle deleted." });
}));

// Always served as WebVTT; .srt is converted on the fly. Cloud subtitles are
// fetched from R2 server-side (tiny file) so conversion/offset still work.
router.get("/:roomId/subtitles/:subtitleId/vtt", requireAuth, wrap(async (req, res) => {
  const room = await getRoom(req.params.roomId);
  if (!room) return res.status(404).end();
  if (!(await assertMember(room.id, req.user.id))) return res.status(403).end();

  const sub = await db.get("SELECT * FROM subtitles WHERE id = ? AND room_id = ?", req.params.subtitleId, room.id);
  if (!sub) return res.status(404).end();

  let buf;
  if (sub.storage === "r2" && sub.object_key) {
    try {
      buf = await getObjectBuffer(sub.object_key);
    } catch {
      return res.status(404).end();
    }
  } else {
    const filePath = path.join(sub.source === "local" ? LOCAL_DIR : UPLOAD_DIR, sub.stored_name);
    if (!fs.existsSync(filePath)) return res.status(404).end();
    buf = fs.readFileSync(filePath);
  }

  const raw = decodeSubtitleBuffer(buf);
  let vtt = sub.format === "srt" ? srtToVtt(raw) : raw.trimStart().startsWith("WEBVTT") ? raw : `WEBVTT\n\n${raw}`;
  const offset = parseFloat(req.query.offset);
  if (Number.isFinite(offset) && offset !== 0) vtt = shiftVtt(vtt, Math.max(-600, Math.min(600, offset)));
  res.set("Cache-Control", "no-cache");
  res.type("text/vtt").send(vtt);
}));

router.use((err, req, res, next) => {
  if (err) return res.status(400).json({ error: err.message });
  next();
});

export default router;
