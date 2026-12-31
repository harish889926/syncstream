import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../lib/api";
import { Socket } from "socket.io-client";
import { subtitleMatchesVideo } from "../lib/subtitleMatch";
import {
  uploadVideoSmart,
  formatRisk,
  FFMPEG_HINT,
  fmtBytes,
  fmtEta,
  UploadCancelled,
  type UploadHandle,
  type UploadProgress,
} from "../lib/upload";

type Video = {
  id: string;
  original_name: string;
  size_bytes: number;
  created_at: number;
  source?: "upload" | "local";
  storage?: "r2" | "local";
  expires_at?: number | null;
  group_key?: string;
  language?: string | null;
  language_label?: string | null;
};

type Subtitle = {
  id: string;
  group_key: string;
  language: string | null;
  language_label: string | null;
  original_name: string;
  format: "srt" | "vtt";
  source?: "upload" | "local";
  storage?: "r2" | "local";
  expires_at?: number | null;
};

type StorageInfo = Awaited<ReturnType<typeof api.storageInfo>>;

function expiryLabel(expiresAt?: number | null): string | null {
  if (!expiresAt) return null;
  const ms = expiresAt - Date.now();
  if (ms <= 0) return "expiring…";
  const h = ms / 3600000;
  if (h < 1) return `expires in ${Math.max(1, Math.round(ms / 60000))}m`;
  if (h < 48) return `expires in ${Math.round(h)}h`;
  return `expires in ${Math.round(h / 24)}d`;
}

// Deterministic poster gradient from the title, so each movie gets its own
// "cover" without needing poster artwork.
function posterStyle(name: string): React.CSSProperties {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  return {
    background: `linear-gradient(140deg, hsl(${hue} 65% 32%), hsl(${(hue + 70) % 360} 70% 18%))`,
  };
}

export default function PlaylistPanel({
  roomId,
  videos,
  subtitles,
  currentVideoId,
  isHost,
  socket,
  onVideosChanged,
  onSubtitlesChanged,
}: {
  roomId: string;
  videos: Video[];
  subtitles: Subtitle[];
  currentVideoId: string | null;
  isHost: boolean;
  socket: Socket;
  onVideosChanged: (videos: Video[]) => void;
  onSubtitlesChanged: (subtitles: Subtitle[]) => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  const subtitleInput = useRef<HTMLInputElement>(null);
  const uploadHandle = useRef<UploadHandle | null>(null);
  const [uploadingSub, setUploadingSub] = useState(false);
  const [uploadName, setUploadName] = useState("");
  const [progress, setProgress] = useState<UploadProgress | null>(null);
  const [pendingFiles, setPendingFiles] = useState<File[] | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanMessage, setScanMessage] = useState("");
  const [error, setError] = useState("");
  const [storage, setStorage] = useState<StorageInfo | null>(null);

  const uploading = progress !== null;

  async function refreshStorage() {
    try {
      setStorage(await api.storageInfo(roomId));
    } catch {
      /* meter is best-effort */
    }
  }
  useEffect(() => {
    refreshStorage();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, videos.length]);

  // Files sharing a group_key are the same movie in different audio
  // languages (Movie.eng.mp4 / Movie.spa.mp4) — one playlist entry.
  const groups = useMemo(() => {
    const map = new Map<string, Video[]>();
    for (const v of videos) {
      const key = v.group_key || v.id;
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(v);
    }
    return [...map.values()].sort(
      (a, b) => Math.max(...b.map((v) => v.created_at)) - Math.max(...a.map((v) => v.created_at))
    );
  }, [videos]);

  async function handleScan() {
    setError("");
    setScanning(true);
    setScanMessage("");
    try {
      const res = await api.scanLocalVideos(roomId);
      if (res.added.length) onVideosChanged([...res.added, ...videos]);
      if (res.addedSubtitles.length) onSubtitlesChanged([...res.addedSubtitles, ...subtitles]);
      setScanMessage(res.message);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setScanning(false);
    }
  }

  // Entry point for picked/dropped files: warn first if any look like they
  // won't play in browsers, so a multi-GB upload isn't wasted.
  function offerFiles(files: File[]) {
    const videoFiles = files.filter((f) => /\.(mp4|mkv|avi|mov|webm)$/i.test(f.name));
    if (!videoFiles.length) {
      setError("No supported video files (MP4, MKV, AVI, MOV, WEBM).");
      return;
    }
    setError("");
    if (videoFiles.some((f) => formatRisk(f))) {
      setPendingFiles(videoFiles);
    } else {
      void uploadQueue(videoFiles);
    }
  }

  async function uploadQueue(files: File[]) {
    for (const file of files) {
      setUploadName(file.name);
      setProgress({ loaded: 0, total: file.size, percent: 0, speedBps: 0, etaSeconds: null, phase: "uploading" });
      const handle = uploadVideoSmart(roomId, file, setProgress);
      uploadHandle.current = handle;
      try {
        const video = await handle.promise;
        onVideosChanged([video, ...videos]);
        videos = [video, ...videos];
      } catch (err: any) {
        if (!(err instanceof UploadCancelled)) setError(err.message);
        break;
      } finally {
        uploadHandle.current = null;
      }
    }
    setProgress(null);
    setUploadName("");
    refreshStorage();
  }

  async function handleSubtitleFile(file: File) {
    setError("");
    setUploadingSub(true);
    try {
      const res = await api.uploadSubtitle(roomId, file);
      onSubtitlesChanged([res.subtitle, ...subtitles]);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setUploadingSub(false);
    }
  }

  async function handleDeleteGroup(group: Video[]) {
    await Promise.all(group.map((v) => api.deleteVideo(roomId, v.id)));
    const ids = new Set(group.map((v) => v.id));
    onVideosChanged(videos.filter((v) => !ids.has(v.id)));
    refreshStorage();
  }

  function selectGroup(group: Video[]) {
    const alreadyPlaying = group.find((v) => v.id === currentVideoId);
    const target =
      alreadyPlaying || group.find((v) => v.language === "eng" || v.language === "en") || group[0];
    socket.emit("playback:changeVideo", { videoId: target.id });
  }

  const cloudMode = storage?.mode === "r2";
  const usedPct = storage ? Math.min(100, (storage.usedBytes / storage.quotaBytes) * 100) : 0;

  return (
    <div
      className={`glass rounded-2xl p-4 transition ${dragOver ? "border-violet-400/70 bg-violet-500/10" : ""}`}
      onDragOver={(e) => {
        if (!isHost) return;
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        if (!isHost) return;
        e.preventDefault();
        setDragOver(false);
        offerFiles([...e.dataTransfer.files]);
      }}
    >
      <div className="flex items-center justify-between mb-1 gap-2 flex-wrap">
        <h3 className="font-display text-sm font-semibold flex items-center gap-2">
          🎞️ Playlist
          {storage && (
            <span
              className={`text-[9px] px-1.5 py-0.5 rounded-full ${
                cloudMode ? "bg-sky-500/15 text-sky-300" : "bg-emerald-500/15 text-emerald-300"
              }`}
            >
              {cloudMode ? "☁️ Cloud" : "💻 Local"}
            </span>
          )}
        </h3>
        {isHost && (
          <div className="flex gap-1.5 flex-wrap">
            {!cloudMode && (
              <button
                onClick={handleScan}
                disabled={scanning}
                className="text-[11px] px-2.5 py-1 rounded-md border border-white/10 text-slate-200 hover:bg-white/5 transition disabled:opacity-60"
                title="Registers movie files you've dropped into the local-videos folder — no upload, no size limit"
              >
                {scanning ? "Scanning…" : "📁 Scan folder"}
              </button>
            )}
            <button
              onClick={() => subtitleInput.current?.click()}
              disabled={uploadingSub}
              className="text-[11px] px-2.5 py-1 rounded-md border border-white/10 text-slate-200 hover:bg-white/5 transition disabled:opacity-60"
              title="Name it to match a movie's group, e.g. Interstellar.eng.srt"
            >
              {uploadingSub ? "Uploading…" : "💬 Add subtitle"}
            </button>
            <button
              onClick={() => fileInput.current?.click()}
              disabled={uploading}
              className="text-[11px] px-2.5 py-1 rounded-md bg-gradient-to-r from-violet-600 to-azure-600 font-medium disabled:opacity-60"
            >
              {uploading ? "Uploading…" : "+ Upload video"}
            </button>
          </div>
        )}
        <input
          ref={fileInput}
          type="file"
          multiple
          accept="video/mp4,video/x-matroska,video/webm,video/quicktime,video/x-msvideo,.mp4,.mkv,.avi,.mov,.webm"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) offerFiles([...e.target.files]);
            e.target.value = "";
          }}
        />
        <input
          ref={subtitleInput}
          type="file"
          accept=".srt,.vtt"
          className="hidden"
          onChange={(e) => e.target.files?.[0] && handleSubtitleFile(e.target.files[0])}
        />
      </div>

      {isHost && (
        <p className="text-[10px] text-slate-500 mb-1">
          {cloudMode
            ? "Drag & drop a movie here — it uploads straight to cloud storage with your connection, then everyone streams from the cloud. Your PC doesn't need to stay on."
            : "Drag & drop a movie here, or drop files into server/local-videos and click Scan folder for big files."}{" "}
          Name language variants <code className="text-slate-400">Movie.eng.mp4</code>,{" "}
          <code className="text-slate-400">Movie.hin.srt</code> to group them.
        </p>
      )}

      {/* Storage meter */}
      {storage && cloudMode && (
        <div className="mb-3 mt-2">
          <div className="flex justify-between text-[10px] text-slate-500 mb-1">
            <span>
              ☁️ Cloud storage: {fmtBytes(storage.usedBytes)} of {fmtBytes(storage.quotaBytes)} free ·{" "}
              {storage.fileCount} file{storage.fileCount === 1 ? "" : "s"}
            </span>
            <span>
              {storage.retentionHours > 0
                ? `auto-deletes after ${storage.retentionHours}h`
                : "kept forever"}
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-white/5 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                usedPct > 90 ? "bg-rose-500" : usedPct > 70 ? "bg-amber-500" : "bg-gradient-to-r from-violet-500 to-azure-500"
              }`}
              style={{ width: `${Math.max(usedPct, storage.usedBytes ? 1 : 0)}%` }}
            />
          </div>
        </div>
      )}

      {/* Format warning before a possibly-unplayable upload */}
      {pendingFiles && (
        <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5">
          <p className="text-xs text-amber-200 font-medium mb-1">
            ⚠️ {pendingFiles.map((f) => f.name).join(", ")}
          </p>
          <p className="text-[11px] text-amber-100/80 mb-1.5">{formatRisk(pendingFiles[0])}</p>
          <p className="text-[10px] text-slate-400 mb-2">
            Convert first (keeps quality, browser-safe):{" "}
            <code className="text-slate-300 break-all">{FFMPEG_HINT}</code>
          </p>
          <div className="flex gap-2">
            <button
              onClick={() => {
                const files = pendingFiles;
                setPendingFiles(null);
                void uploadQueue(files);
              }}
              className="text-[11px] px-2.5 py-1 rounded-md bg-amber-500/80 text-black font-medium"
            >
              Upload anyway
            </button>
            <button
              onClick={() => setPendingFiles(null)}
              className="text-[11px] px-2.5 py-1 rounded-md border border-white/15 text-slate-200"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Upload progress */}
      {progress && (
        <div className="mb-3 rounded-xl border border-white/10 bg-white/5 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <p className="text-xs text-slate-200 truncate">
              {progress.phase === "finishing" ? "Finishing…" : `Uploading ${uploadName}`}
            </p>
            <button
              onClick={() => uploadHandle.current?.cancel()}
              className="text-[11px] px-2 py-0.5 rounded border border-rose-500/40 text-rose-300 shrink-0"
            >
              Cancel
            </button>
          </div>
          <div className="h-2 rounded-full bg-white/5 overflow-hidden mb-1.5">
            <div
              className="h-full bg-gradient-to-r from-violet-500 to-azure-500 rounded-full transition-all"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <p className="text-[10px] text-slate-400 tabular-nums">
            {progress.percent}% · {fmtBytes(progress.loaded)} / {fmtBytes(progress.total)}
            {progress.speedBps > 0 && ` · ${(progress.speedBps / 1024 / 1024).toFixed(1)} MB/s`}
            {progress.etaSeconds !== null && progress.phase === "uploading" && ` · ${fmtEta(progress.etaSeconds)}`}
          </p>
        </div>
      )}

      {scanMessage && <p className="text-xs text-violet-300 mb-2">{scanMessage}</p>}
      {error && <p className="text-xs text-rose-300 mb-2">{error}</p>}

      <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
        {groups.length === 0 && (
          <div className="text-center py-6">
            <div className="text-3xl mb-2">🍿</div>
            <p className="text-xs text-slate-400">
              {isHost ? "No movies yet — drag one in to start the party." : "No movies yet. Waiting for the host…"}
            </p>
          </div>
        )}
        {groups.map((group) => {
          const isPlaying = group.some((v) => v.id === currentVideoId);
          const rep = group[0];
          const displayName = group.length > 1 ? rep.group_key || rep.original_name : rep.original_name;
          const subCount = subtitles.filter((s) => group.some((v) => subtitleMatchesVideo(s, v))).length;
          const totalSize = group.reduce((a, v) => a + v.size_bytes, 0);
          const expiry = expiryLabel(rep.expires_at);
          return (
            <div
              key={rep.group_key || rep.id}
              onClick={() => selectGroup(group)}
              className={`flex items-center gap-3 px-2.5 py-2 rounded-xl cursor-pointer transition ${
                isPlaying
                  ? "bg-violet-600/20 border border-violet-500/40"
                  : "border border-transparent hover:bg-white/5"
              }`}
            >
              <div
                className="w-10 h-14 rounded-lg shrink-0 grid place-items-center text-base shadow-lg"
                style={posterStyle(displayName)}
              >
                {isPlaying ? "▶️" : "🎬"}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs text-slate-100 truncate font-medium">{displayName}</p>
                <p className="text-[10px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                  <span>{fmtBytes(totalSize)}</span>
                  {rep.storage === "r2" ? (
                    <span className="px-1.5 py-px rounded-full bg-sky-500/15 text-sky-300">☁️ Cloud</span>
                  ) : (
                    <span className="px-1.5 py-px rounded-full bg-emerald-500/15 text-emerald-300">
                      {rep.source === "local" ? "📁 Local" : "💻 Local"}
                    </span>
                  )}
                  {group.length > 1 && (
                    <span className="px-1.5 py-px rounded-full bg-azure-500/15 text-azure-300">
                      🌐 {group.map((v) => v.language_label || v.language).join(", ")}
                    </span>
                  )}
                  {subCount > 0 && (
                    <span className="px-1.5 py-px rounded-full bg-violet-500/15 text-violet-300">💬 CC</span>
                  )}
                  {expiry && <span className="text-amber-300/80">⏳ {expiry}</span>}
                </p>
              </div>
              {isPlaying && <span className="text-[10px] text-violet-300 shrink-0">Now playing</span>}
              {isHost && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    handleDeleteGroup(group);
                  }}
                  className="text-xs text-slate-500 hover:text-rose-400 shrink-0 ml-1"
                  title="Remove from playlist"
                >
                  ✕
                </button>
              )}
            </div>
          );
        })}
      </div>
      <p className="text-[10px] text-slate-500 mt-2">Supports MP4, MKV, AVI, MOV, WEBM. Subtitles: SRT, VTT.</p>
    </div>
  );
}
