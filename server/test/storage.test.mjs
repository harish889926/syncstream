// Unit tests for the storage helpers + offline presigned-URL generation.
// No real R2 account needed: signing is pure local crypto, so fake
// credentials prove the URL shape the browser will use.
import { test } from "node:test";
import assert from "node:assert/strict";

process.env.R2_ACCOUNT_ID = "fakeaccountid";
process.env.R2_ACCESS_KEY_ID = "FAKEACCESSKEY";
process.env.R2_SECRET_ACCESS_KEY = "fakesecretkeyfakesecretkeyfakesecret";
process.env.R2_BUCKET = "syncstream-test";
delete process.env.R2_PUBLIC_BASE_URL;

const storage = await import("../src/lib/storage.js");

test("storage mode detects R2 from env", () => {
  assert.equal(storage.storageMode(), "r2");
  assert.equal(storage.isCloudStorage(), true);
});

test("validateVideoUpload accepts mp4/mkv, rejects exe and oversize", () => {
  assert.equal(storage.validateVideoUpload({ filename: "Movie.mp4", contentType: "video/mp4", sizeBytes: 1000 }).ok, true);
  // Browsers often report MKV as octet-stream or empty — still fine.
  assert.equal(storage.validateVideoUpload({ filename: "Movie.mkv", contentType: "application/octet-stream", sizeBytes: 1000 }).ok, true);
  assert.equal(storage.validateVideoUpload({ filename: "Movie.mkv", contentType: "", sizeBytes: 1000 }).ok, true);
  assert.equal(storage.validateVideoUpload({ filename: "evil.exe", contentType: "video/mp4", sizeBytes: 1000 }).ok, false);
  assert.equal(storage.validateVideoUpload({ filename: "Movie.mp4", contentType: "text/html", sizeBytes: 1000 }).ok, false);
  assert.equal(storage.validateVideoUpload({ filename: "Movie.mp4", contentType: "video/mp4", sizeBytes: 0 }).ok, false);
  assert.equal(
    storage.validateVideoUpload({ filename: "Movie.mp4", contentType: "video/mp4", sizeBytes: 999 * 1024 ** 3 }).ok,
    false
  );
});

test("validateSubtitleUpload", () => {
  assert.equal(storage.validateSubtitleUpload({ filename: "Movie.eng.srt", sizeBytes: 100 }).ok, true);
  assert.equal(storage.validateSubtitleUpload({ filename: "Movie.ass", sizeBytes: 100 }).ok, false);
  assert.equal(storage.validateSubtitleUpload({ filename: "Movie.srt", sizeBytes: 50 * 1024 * 1024 }).ok, false);
});

test("object keys are server-chosen and traversal-proof", () => {
  const key = storage.makeObjectKey("video", "ABC123", ".mp4");
  assert.match(key, /^videos\/ABC123\/[A-Za-z0-9_-]+\.mp4$/);
  const evil = storage.makeObjectKey("video", "../../etc", ".mp4");
  assert.ok(!evil.includes(".."), evil);
  const sub = storage.makeObjectKey("subtitle", "ABC123", ".srt");
  assert.match(sub, /^subtitles\/ABC123\//);
});

test("planParts: 16MiB parts, sane counts", () => {
  assert.deepEqual(storage.planParts(1024), { partSize: 16 * 1024 * 1024, partCount: 1 });
  assert.equal(storage.planParts(100 * 1024 * 1024).partCount, 7);
  assert.equal(storage.planParts(8 * 1024 ** 3).partCount, 512);
});

test("presigned part + playback URLs sign offline with fake credentials", async () => {
  const key = "videos/ABC123/testmovie.mp4";
  const parts = await storage.presignPartUrls(key, "fake-upload-id", [1, 2]);
  assert.equal(parts.length, 2);
  for (const p of parts) {
    const u = new URL(p.url);
    assert.ok(u.hostname.includes("r2.cloudflarestorage.com"), u.hostname);
    assert.ok(u.pathname.includes("testmovie.mp4"));
    assert.equal(u.searchParams.get("partNumber"), String(p.partNumber));
    assert.equal(u.searchParams.get("uploadId"), "fake-upload-id");
    assert.ok(u.searchParams.get("X-Amz-Signature"), "signed");
    assert.ok(u.searchParams.get("X-Amz-Expires"), "expiry set");
  }
  const { url, expiresAt } = await storage.presignGetUrl(key);
  const u = new URL(url);
  assert.ok(u.searchParams.get("X-Amz-Signature"));
  assert.ok(expiresAt > Date.now());
});

test("retention env parsing", () => {
  delete process.env.VIDEO_RETENTION_HOURS;
  assert.equal(storage.retentionHours(), 72);
  process.env.VIDEO_RETENTION_HOURS = "0";
  assert.equal(storage.retentionHours(), 0);
  assert.equal(storage.expiresAtFromNow(), null);
  process.env.VIDEO_RETENTION_HOURS = "48";
  assert.ok(Math.abs(storage.expiresAtFromNow() - (Date.now() + 48 * 3600 * 1000)) < 5000);
  delete process.env.VIDEO_RETENTION_HOURS;
});
