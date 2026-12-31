// Smart video upload.
//
// Cloud mode: the file goes DIRECTLY from this browser to Cloudflare R2 in
// parallel multipart chunks (presigned URLs from our backend) — the backend
// never touches movie bytes, so a multi-GB upload over a fast home uplink
// is limited only by that uplink. Per-part retry, aggregate progress with
// speed + ETA, and cancel (which aborts the multipart upload server-side).
//
// Local mode: classic form upload to the backend disk, with the same
// progress reporting.

import { api, API_ROOT, getToken } from "./api";

export type UploadProgress = {
  loaded: number;
  total: number;
  percent: number;
  speedBps: number;
  etaSeconds: number | null;
  phase: "uploading" | "finishing";
};

export class UploadCancelled extends Error {
  constructor() {
    super("Upload cancelled.");
    this.name = "UploadCancelled";
  }
}

export type UploadHandle = {
  promise: Promise<any>;
  cancel: () => void;
};

// Extensions/containers that frequently contain codecs browsers can't decode.
// MP4 (H.264 + AAC) and WebM are the safe ones.
export function formatRisk(file: File): string | null {
  const name = file.name.toLowerCase();
  if (/\.(mkv|avi|mov)$/.test(name)) {
    return "This file may not play in browsers — MKV/AVI/MOV often contain HEVC/H.265 video or AC3/DTS audio, which Chrome/Safari can't decode. MP4 with H.264 + AAC is safest.";
  }
  return null;
}

export const FFMPEG_HINT =
  "ffmpeg -i movie.mkv -map 0:v:0 -map 0:a:0 -c:v libx264 -crf 20 -c:a aac -movflags +faststart movie.mp4";

function progressReporter(total: number, onProgress: (p: UploadProgress) => void) {
  const startedAt = Date.now();
  let lastLoaded = 0;
  let lastAt = startedAt;
  let speed = 0;
  return (loaded: number, phase: UploadProgress["phase"] = "uploading") => {
    const now = Date.now();
    const dt = (now - lastAt) / 1000;
    if (dt >= 0.5 && loaded >= lastLoaded) {
      const instant = (loaded - lastLoaded) / dt;
      speed = speed === 0 ? instant : speed * 0.7 + instant * 0.3;
      lastLoaded = loaded;
      lastAt = now;
    }
    onProgress({
      loaded,
      total,
      percent: total ? Math.min(100, Math.round((loaded / total) * 100)) : 0,
      speedBps: speed,
      etaSeconds: speed > 0 && loaded < total ? (total - loaded) / speed : loaded >= total ? 0 : null,
      phase,
    });
  };
}

export function uploadVideoSmart(
  roomId: string,
  file: File,
  onProgress: (p: UploadProgress) => void
): UploadHandle {
  let cancelled = false;
  let cancelImpl: () => void = () => {};
  const promise = (async () => {
    const init = await api.uploadInit(roomId, {
      filename: file.name,
      contentType: file.type || "",
      sizeBytes: file.size,
    });
    if (cancelled) throw new UploadCancelled();
    if (init.mode === "local") {
      return uploadLocal(roomId, file, onProgress, (fn) => (cancelImpl = fn), () => cancelled);
    }
    return uploadToR2(roomId, file, init, onProgress, (fn) => (cancelImpl = fn), () => cancelled);
  })();
  return {
    promise,
    cancel: () => {
      cancelled = true;
      cancelImpl();
    },
  };
}

function uploadLocal(
  roomId: string,
  file: File,
  onProgress: (p: UploadProgress) => void,
  setCancel: (fn: () => void) => void,
  isCancelled: () => boolean
): Promise<any> {
  const report = progressReporter(file.size, onProgress);
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("video", file);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${API_ROOT}/api/videos/${roomId}/upload`);
    const token = getToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    setCancel(() => xhr.abort());
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) report(e.loaded);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        report(file.size, "finishing");
        resolve(JSON.parse(xhr.responseText).video);
      } else {
        let msg = "Upload failed";
        try {
          msg = JSON.parse(xhr.responseText || "{}").error || msg;
        } catch { /* keep default */ }
        reject(new Error(msg));
      }
    };
    xhr.onerror = () => reject(new Error("Upload failed — connection dropped."));
    xhr.onabort = () => reject(new UploadCancelled());
    if (isCancelled()) return reject(new UploadCancelled());
    xhr.send(form);
  });
}

async function uploadToR2(
  roomId: string,
  file: File,
  init: { sessionId?: string; partSize?: number; partCount?: number },
  onProgress: (p: UploadProgress) => void,
  setCancel: (fn: () => void) => void,
  isCancelled: () => boolean
): Promise<any> {
  const sessionId = init.sessionId!;
  const partSize = init.partSize!;
  const partCount = init.partCount!;
  const report = progressReporter(file.size, onProgress);
  const partLoaded = new Array<number>(partCount + 1).fill(0);
  const etags = new Map<number, string>();
  const activeXhrs = new Set<XMLHttpRequest>();

  setCancel(() => {
    for (const xhr of activeXhrs) xhr.abort();
    // Best-effort: tell the server to abort the multipart upload in R2.
    api.uploadAbort(roomId, sessionId).catch(() => {});
  });

  const reportTotal = () => report(partLoaded.reduce((a, b) => a + b, 0));

  async function uploadPart(partNumber: number, url: string): Promise<void> {
    const start = (partNumber - 1) * partSize;
    const blob = file.slice(start, Math.min(start + partSize, file.size));
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (isCancelled()) throw new UploadCancelled();
      try {
        const etag = await new Promise<string>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          activeXhrs.add(xhr);
          xhr.open("PUT", url);
          xhr.upload.onprogress = (e) => {
            if (e.lengthComputable) {
              partLoaded[partNumber] = e.loaded;
              reportTotal();
            }
          };
          xhr.onload = () => {
            activeXhrs.delete(xhr);
            if (xhr.status >= 200 && xhr.status < 300) {
              // R2 returns the part ETag in a header; the bucket CORS policy
              // must expose it (see DEPLOY.md) or this comes back null.
              const et = xhr.getResponseHeader("ETag");
              if (!et) {
                reject(new Error("Upload part finished but no ETag was readable — check the R2 bucket CORS policy (ExposeHeaders must include ETag)."));
              } else {
                partLoaded[partNumber] = blob.size;
                reportTotal();
                resolve(et);
              }
            } else {
              reject(new Error(`Part ${partNumber} failed (HTTP ${xhr.status}).`));
            }
          };
          xhr.onerror = () => {
            activeXhrs.delete(xhr);
            reject(new Error(`Part ${partNumber} failed — connection dropped.`));
          };
          xhr.onabort = () => {
            activeXhrs.delete(xhr);
            reject(new UploadCancelled());
          };
          xhr.send(blob);
        });
        etags.set(partNumber, etag);
        return;
      } catch (err: any) {
        if (err instanceof UploadCancelled || isCancelled()) throw new UploadCancelled();
        lastError = err;
        partLoaded[partNumber] = 0;
        reportTotal();
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
        // Refresh the presigned URL for the retry (the old one may have expired).
        const fresh = await api.uploadPartUrls(roomId, sessionId, [partNumber]);
        url = fresh.parts[0].url;
      }
    }
    throw lastError || new Error(`Part ${partNumber} failed.`);
  }

  try {
    const CONCURRENCY = 4;
    let nextPart = 1;
    async function worker() {
      while (nextPart <= partCount) {
        if (isCancelled()) throw new UploadCancelled();
        const batch: number[] = [];
        while (batch.length < CONCURRENCY && nextPart <= partCount) batch.push(nextPart++);
        const { parts } = await api.uploadPartUrls(roomId, sessionId, batch);
        await Promise.all(parts.map((p) => uploadPart(p.partNumber, p.url)));
      }
    }
    // One worker pulling batches of CONCURRENCY keeps exactly ~4 parts in
    // flight and presigns URLs just-in-time so they don't expire mid-upload.
    await worker();
    if (isCancelled()) throw new UploadCancelled();
    report(file.size, "finishing");
    const parts = [...etags.entries()]
      .map(([partNumber, etag]) => ({ partNumber, etag }))
      .sort((a, b) => a.partNumber - b.partNumber);
    const res = await api.uploadComplete(roomId, sessionId, parts);
    return res.video;
  } catch (err) {
    if (!(err instanceof UploadCancelled)) {
      // Don't leave a half-finished multipart upload behind on failure.
      api.uploadAbort(roomId, sessionId).catch(() => {});
    }
    throw err;
  }
}

export function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function fmtEta(seconds: number | null): string {
  if (seconds === null || !isFinite(seconds)) return "";
  if (seconds < 60) return `${Math.ceil(seconds)}s left`;
  const m = Math.floor(seconds / 60);
  const s = Math.ceil(seconds % 60);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m left` : `${m}m ${s}s left`;
}
