// Expiry cleanup for cloud storage. R2's free tier is 10 GB, so uploaded
// movies/subtitles expire after VIDEO_RETENTION_HOURS (default 72, 0 = keep
// forever) and are deleted from R2 + the DB. Local-library files are NEVER
// touched — only rows with storage='r2' and a passed expires_at.
import db from "../db.js";
import { emitToRoom } from "../realtime.js";
import { isCloudStorage, deleteObject, abortMultipartUpload } from "./storage.js";

export async function cleanupExpired() {
  const now = Date.now();
  let removed = 0;

  if (isCloudStorage()) {
    for (const table of ["videos", "subtitles"]) {
      const rows = await db.all(
        `SELECT id, room_id, object_key FROM ${table} WHERE storage = 'r2' AND expires_at IS NOT NULL AND expires_at < ?`,
        now
      );
      for (const row of rows) {
        try {
          await deleteObject(row.object_key);
        } catch (err) {
          console.error(`Cleanup: failed to delete R2 object ${row.object_key}:`, err.message);
          continue; // keep the row so a later run retries instead of orphaning the object
        }
        await db.run(`DELETE FROM ${table} WHERE id = ?`, row.id);
        if (table === "videos") {
          await db.run("UPDATE rooms SET current_video_id = NULL WHERE current_video_id = ?", row.id);
        }
        emitToRoom(row.room_id, table === "videos" ? "videos:expired" : "subtitles:expired", { id: row.id });
        removed++;
      }
    }
  }

  // Abandoned multipart uploads (browser closed mid-upload) older than a day:
  // abort them so incomplete parts don't sit in the bucket. R2 doesn't charge
  // for incomplete parts, but tidiness matters for the storage meter story.
  const stale = await db.all("SELECT * FROM pending_uploads WHERE created_at < ?", now - 24 * 3600 * 1000);
  for (const p of stale) {
    if (isCloudStorage()) {
      try {
        await abortMultipartUpload(p.object_key, p.s3_upload_id);
      } catch {
        /* already gone — fine */
      }
    }
    await db.run("DELETE FROM pending_uploads WHERE id = ?", p.id);
  }

  if (removed) console.log(`Cleanup: removed ${removed} expired cloud file(s).`);
  return removed;
}

export function startCleanupJob() {
  const run = () => cleanupExpired().catch((err) => console.error("Cleanup failed:", err.message));
  run(); // on startup
  const timer = setInterval(run, 60 * 60 * 1000); // hourly
  timer.unref?.();
  return timer;
}
