// Storage layer: where movie/subtitle bytes live.
//
// Cloud mode (R2_* env vars set): Cloudflare R2, S3-compatible, 10 GB free,
// zero egress. The browser uploads DIRECTLY to R2 via presigned multipart
// URLs and streams directly from R2 via short-lived presigned GET URLs —
// movie bytes never pass through this server, so the free Render backend
// (which sleeps and has an ephemeral disk) is never in the data path.
//
// Local mode (no R2 env): exactly as before — uploads on disk, local-videos
// folder scan, range streaming from disk.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { nanoid } from "nanoid";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, "..", "..");

export const UPLOAD_DIR = process.env.UPLOAD_DIR
  ? path.resolve(process.env.UPLOAD_DIR)
  : path.join(SERVER_DIR, "uploads");
export const LOCAL_DIR = process.env.LOCAL_VIDEOS_DIR
  ? path.resolve(process.env.LOCAL_VIDEOS_DIR)
  : path.join(SERVER_DIR, "local-videos");
for (const dir of [UPLOAD_DIR, LOCAL_DIR]) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* read-only fs in some cloud setups */ }
}

export const EXT_MIME = {
  ".mp4": "video/mp4",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".avi": "video/x-msvideo",
};
export const SUBTITLE_EXTS = { ".srt": "srt", ".vtt": "vtt" };
export const ALLOWED_MIME = new Set(Object.values(EXT_MIME));

export function maxUploadBytes() {
  return (Number(process.env.MAX_UPLOAD_MB) || 8192) * 1024 * 1024;
}
export function retentionHours() {
  const v = process.env.VIDEO_RETENTION_HOURS;
  if (v === undefined || v === "") return 72;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : 72;
}
export function expiresAtFromNow() {
  const h = retentionHours();
  return h === 0 ? null : Date.now() + h * 3600 * 1000;
}
export function playbackUrlTtlSeconds() {
  return Math.min(Math.max(Number(process.env.PLAYBACK_URL_TTL_SECONDS) || 6 * 3600, 300), 7 * 24 * 3600);
}
export function partUrlTtlSeconds() {
  return Math.min(Math.max(Number(process.env.UPLOAD_PART_URL_TTL_SECONDS) || 3600, 300), 7 * 24 * 3600);
}

// Read env dynamically (not once at import) so tests can set fake credentials.
export function r2Config() {
  const accountId = process.env.R2_ACCOUNT_ID || "";
  const accessKeyId = process.env.R2_ACCESS_KEY_ID || "";
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY || "";
  const bucket = process.env.R2_BUCKET || "";
  const endpoint =
    process.env.R2_ENDPOINT ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : "");
  return { accountId, accessKeyId, secretAccessKey, bucket, endpoint };
}

export function storageMode() {
  const c = r2Config();
  return c.bucket && c.accessKeyId && c.secretAccessKey && c.endpoint ? "r2" : "local";
}
export function isCloudStorage() {
  return storageMode() === "r2";
}

let cachedClient = null;
let cachedClientKey = "";
async function s3() {
  const c = r2Config();
  const key = `${c.endpoint}|${c.accessKeyId}|${c.bucket}`;
  if (cachedClient && cachedClientKey === key) return cachedClient;
  const { S3Client } = await import("@aws-sdk/client-s3");
  cachedClient = new S3Client({
    region: process.env.R2_REGION || "auto",
    endpoint: c.endpoint,
    forcePathStyle: process.env.R2_FORCE_PATH_STYLE === "1",
    credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey },
  });
  cachedClientKey = key;
  return cachedClient;
}

// --- Validation (pure helpers, unit-tested) ---

// Browsers report MKV/AVI mime types inconsistently (sometimes empty or
// octet-stream), so extension is the primary gate; a present, specific
// video mime must still be one we allow.
export function validateVideoUpload({ filename, contentType, sizeBytes }) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  if (!EXT_MIME[ext]) {
    return { ok: false, error: "Unsupported video format. Use MP4, MKV, AVI, MOV, or WEBM." };
  }
  const mime = String(contentType || "").toLowerCase().split(";")[0].trim();
  if (mime && mime !== "application/octet-stream" && !ALLOWED_MIME.has(mime)) {
    return { ok: false, error: "Unsupported video format. Use MP4, MKV, AVI, MOV, or WEBM." };
  }
  const size = Number(sizeBytes);
  if (!Number.isFinite(size) || size <= 0) return { ok: false, error: "File size is required." };
  if (size > maxUploadBytes()) {
    return { ok: false, error: `File is too large (max ${Math.round(maxUploadBytes() / 1024 / 1024)} MB).` };
  }
  return { ok: true, ext, mimeType: EXT_MIME[ext], sizeBytes: Math.floor(size) };
}

export function validateSubtitleUpload({ filename, sizeBytes }) {
  const ext = path.extname(String(filename || "")).toLowerCase();
  if (!SUBTITLE_EXTS[ext]) return { ok: false, error: "Unsupported subtitle format. Use .srt or .vtt." };
  const size = Number(sizeBytes);
  if (Number.isFinite(size) && size > 5 * 1024 * 1024) {
    return { ok: false, error: "Subtitle file is too large (max 5 MB)." };
  }
  return { ok: true, ext, format: SUBTITLE_EXTS[ext] };
}

// The server always chooses the object key — a client-supplied filename is
// display metadata only, never a path (no traversal, no collisions, no
// overwriting someone else's object).
export function makeObjectKey(kind, roomId, ext) {
  const safeExt = /^\.[a-z0-9]{1,8}$/i.test(ext || "") ? ext.toLowerCase() : "";
  const safeRoom = String(roomId || "room").replace(/[^A-Za-z0-9_-]/g, "");
  return `${kind === "subtitle" ? "subtitles" : "videos"}/${safeRoom}/${nanoid(16)}${safeExt}`;
}

// 16 MiB parts: a 8 GB file is 512 parts (S3 limit is 10,000), each part is
// big enough that per-request overhead is negligible on a fast uplink, small
// enough that retrying one part is cheap. Grows for absurd sizes.
export function planParts(sizeBytes) {
  const MiB = 1024 * 1024;
  let partSize = 16 * MiB;
  while (Math.ceil(sizeBytes / partSize) > 9000) partSize *= 2;
  return { partSize, partCount: Math.max(1, Math.ceil(sizeBytes / partSize)) };
}

// --- R2 operations ---

export async function createMultipartUpload(objectKey, mimeType) {
  const { CreateMultipartUploadCommand } = await import("@aws-sdk/client-s3");
  const client = await s3();
  const out = await client.send(
    new CreateMultipartUploadCommand({
      Bucket: r2Config().bucket,
      Key: objectKey,
      ContentType: mimeType,
    })
  );
  return out.UploadId;
}

export async function presignPartUrls(objectKey, uploadId, partNumbers) {
  const { UploadPartCommand } = await import("@aws-sdk/client-s3");
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
  const client = await s3();
  const expiresIn = partUrlTtlSeconds();
  const parts = [];
  for (const partNumber of partNumbers) {
    const url = await getSignedUrl(
      client,
      new UploadPartCommand({
        Bucket: r2Config().bucket,
        Key: objectKey,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      { expiresIn }
    );
    parts.push({ partNumber, url });
  }
  return parts;
}

export async function completeMultipartUpload(objectKey, uploadId, parts) {
  const { CompleteMultipartUploadCommand } = await import("@aws-sdk/client-s3");
  const client = await s3();
  const sorted = [...parts]
    .sort((a, b) => a.partNumber - b.partNumber)
    .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag }));
  await client.send(
    new CompleteMultipartUploadCommand({
      Bucket: r2Config().bucket,
      Key: objectKey,
      UploadId: uploadId,
      MultipartUpload: { Parts: sorted },
    })
  );
}

export async function abortMultipartUpload(objectKey, uploadId) {
  const { AbortMultipartUploadCommand } = await import("@aws-sdk/client-s3");
  const client = await s3();
  await client.send(
    new AbortMultipartUploadCommand({ Bucket: r2Config().bucket, Key: objectKey, UploadId: uploadId })
  );
}

export async function headObject(objectKey) {
  const { HeadObjectCommand } = await import("@aws-sdk/client-s3");
  const client = await s3();
  const out = await client.send(new HeadObjectCommand({ Bucket: r2Config().bucket, Key: objectKey }));
  return { sizeBytes: Number(out.ContentLength || 0), contentType: out.ContentType || null, etag: out.ETag || null };
}

export async function deleteObject(objectKey) {
  if (!objectKey) return;
  const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
  const client = await s3();
  await client.send(new DeleteObjectCommand({ Bucket: r2Config().bucket, Key: objectKey }));
}

export async function putObject(objectKey, body, contentType) {
  const { PutObjectCommand } = await import("@aws-sdk/client-s3");
  const client = await s3();
  await client.send(
    new PutObjectCommand({ Bucket: r2Config().bucket, Key: objectKey, Body: body, ContentType: contentType })
  );
}

export async function getObjectBuffer(objectKey) {
  const { GetObjectCommand } = await import("@aws-sdk/client-s3");
  const client = await s3();
  const out = await client.send(new GetObjectCommand({ Bucket: r2Config().bucket, Key: objectKey }));
  const chunks = [];
  for await (const chunk of out.Body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

// Playback URL for an R2 object. With R2_PUBLIC_BASE_URL set (a public custom
// domain attached to the bucket) the URL is stable and CDN-cached — but then
// anyone who gets the link can watch, so presigned (default) is safer.
export async function presignGetUrl(objectKey) {
  const publicBase = (process.env.R2_PUBLIC_BASE_URL || "").replace(/\/+$/, "");
  if (publicBase) {
    const encoded = objectKey.split("/").map(encodeURIComponent).join("/");
    return { url: `${publicBase}/${encoded}`, expiresAt: null };
  }
  const { GetObjectCommand } = await import("@aws-sdk/client-s3");
  const { getSignedUrl } = await import("@aws-sdk/s3-request-presigner");
  const client = await s3();
  const expiresIn = playbackUrlTtlSeconds();
  const url = await getSignedUrl(
    client,
    new GetObjectCommand({ Bucket: r2Config().bucket, Key: objectKey }),
    { expiresIn }
  );
  return { url, expiresAt: Date.now() + expiresIn * 1000 };
}
