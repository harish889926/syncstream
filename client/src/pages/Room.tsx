import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api, API_ROOT } from "../lib/api";
import { getSocket } from "../lib/socket";
import { useAuth } from "../context/AuthContext";
import Navbar from "../components/Navbar";
import VideoPlayer from "../components/VideoPlayer";
import Chat from "../components/Chat";
import FloatingChatOverlay from "../components/FloatingChatOverlay";
import MembersPanel from "../components/MembersPanel";
import PlaylistPanel from "../components/PlaylistPanel";
import VideoChatPanel from "../components/VideoChatPanel";
import ConnectTvModal from "../components/ConnectTvModal";
import Reactions from "../components/Reactions";
import { QRCodeSVG } from "qrcode.react";
import { subtitleMatchesVideo } from "../lib/subtitleMatch";

type ConnStatus = "connected" | "reconnecting" | "disconnected";

export default function Room() {
  const { roomId } = useParams<{ roomId: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [room, setRoom] = useState<any>(null);
  const [members, setMembers] = useState<any[]>([]);
  const [videos, setVideos] = useState<any[]>([]);
  const [subtitles, setSubtitles] = useState<any[]>([]);
  const [showTvModal, setShowTvModal] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const [copied, setCopied] = useState(false);
  const [bufferingWaiting, setBufferingWaiting] = useState<string[]>([]);
  const [bufferingSync, setBufferingSync] = useState(true);
  const [countdown, setCountdown] = useState<{ startsAt: number; username?: string } | null>(null);
  const [countdownLeft, setCountdownLeft] = useState(0);
  // Presigned cloud playback URL for the active video (local mode: stream URL).
  const [cloudUrl, setCloudUrl] = useState<{ videoId: string; url: string } | null>(null);
  // "Play my own copy": the viewer picks the same movie file from their own
  // disk. Only play/pause/position stay synced, so nothing streams from the
  // host at all — the real fix when a big file buffers over a home upload link.
  const [localFile, setLocalFile] = useState<{ url: string; name: string } | null>(null);
  const localFileRef = useRef<string | null>(null);
  const ownCopyInput = useRef<HTMLInputElement>(null);
  const [videoDuration, setVideoDuration] = useState(0);
  const [speed, setSpeed] = useState<{ mbps: number } | null>(null);
  const [testing, setTesting] = useState(false);

  function clearLocalFile() {
    if (localFileRef.current) URL.revokeObjectURL(localFileRef.current);
    localFileRef.current = null;
    setLocalFile(null);
  }
  function handleOwnCopy(file: File) {
    clearLocalFile();
    const url = URL.createObjectURL(file);
    localFileRef.current = url;
    setLocalFile({ url, name: file.name });
  }
  useEffect(() => () => {
    if (localFileRef.current) URL.revokeObjectURL(localFileRef.current);
  }, []);

  async function runSpeedTest() {
    setTesting(true);
    setSpeed(null);
    try {
      const r = await api.speedTest(8);
      setSpeed({ mbps: r.mbps });
    } catch {
      setSpeed({ mbps: -1 });
    } finally {
      setTesting(false);
    }
  }
  const [messages, setMessages] = useState<any[]>([]);
  const [online, setOnline] = useState<any[]>([]);
  const [theater, setTheater] = useState(false);
  const [currentVideoId, setCurrentVideoId] = useState<string | null>(null);
  const [playbackSnapshot, setPlaybackSnapshot] = useState<any>(null);
  const [connStatus, setConnStatus] = useState<ConnStatus>("connected");
  // Bumped every time we (re)load a fresh snapshot from the server, so Chat
  // remounts with the latest message history instead of silently missing
  // whatever arrived while disconnected.
  const [chatReloadKey, setChatReloadKey] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showFsChat, setShowFsChat] = useState(true);
  const [localVariantId, setLocalVariantId] = useState<string | null>(null);
  // undefined = nobody has chosen yet (use the best matching subtitle),
  // null = explicitly Off, string = a specific subtitle.
  const [localSubtitleId, setLocalSubtitleId] = useState<string | null | undefined>(undefined);
  const [subtitleOffset, setSubtitleOffset] = useState(0); // seconds, + = later
  const stageRef = useRef<HTMLDivElement>(null);
  const prevVideoIdRef = useRef<string | null>(null);

  const socket = getSocket();

  // Track OS-level fullscreen state (covers Esc, F11, browser UI exits too —
  // not just our own toggle button).
  useEffect(() => {
    function onFullscreenChange() {
      const fs = !!document.fullscreenElement;
      setIsFullscreen(fs);
      if (fs) setShowFsChat(true); // default to visible each time fullscreen is (re)entered
    }
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else stageRef.current?.requestFullscreen();
  }

  useEffect(() => {
    if (!roomId) return;
    const rid = roomId; // narrow once so the nested async closure sees `string`, not `string | undefined`
    let cancelled = false;

    // Pulls a fresh snapshot of the room (members, videos, chat history,
    // current playback state) and rejoins the socket room. Called on first
    // load AND every time the socket (re)connects — including automatic
    // reconnects after a network drop — so nothing stays stale.
    async function loadSnapshot() {
      try {
        const data = await api.getRoom(rid);
        if (cancelled) return;
        setRoom(data.room);
        setMembers(data.members);
        setVideos(data.videos);
        setSubtitles(data.subtitles || []);
        setMessages(data.messages);
        setCurrentVideoId(data.room.currentVideoId);
        prevVideoIdRef.current = data.room.currentVideoId;
        setPlaybackSnapshot(data.room.playbackState);
        setLoading(false);
        setError("");
        setChatReloadKey((k) => k + 1);
        socket.emit("room:join", { roomId: rid });
      } catch (err: any) {
        if (!cancelled) {
          setError(err.message);
          setLoading(false);
        }
      }
    }

    function onConnect() {
      setConnStatus("connected");
      loadSnapshot();
    }
    function onDisconnect() {
      setConnStatus("disconnected");
    }
    function onReconnectAttempt() {
      setConnStatus("reconnecting");
    }
    function onPresence(list: any[]) {
      setOnline(list);
    }
    function onKicked({ reason }: { reason: string }) {
      alert(reason);
      navigate("/");
    }
    function onLocked({ locked }: { locked: boolean }) {
      setRoom((r: any) => (r ? { ...r, isLocked: locked } : r));
    }
    function onHostChanged({ newHostId }: { newHostId: string }) {
      setRoom((r: any) => (r ? { ...r, hostId: newHostId } : r));
    }
    function onSync(state: any) {
      const newId = state.currentVideoId ?? null;
      setCurrentVideoId(newId);
      // Only clear the local language preference on an actual video change
      // (a different movie, or a different pick within the same group) —
      // not on every play/pause/seek broadcast, which also carries the same
      // currentVideoId and would otherwise silently undo the choice.
      if (newId !== prevVideoIdRef.current) {
        setLocalVariantId(null);
        setLocalSubtitleId(undefined);
        setSubtitleOffset(0);
        clearLocalFile(); // a different movie — the old local copy no longer applies
      }
      prevVideoIdRef.current = newId;
    }
    function onVideosChanged({ videos }: { videos: any[] }) {
      setVideos(videos);
    }
    function onSubtitlesChanged({ subtitles }: { subtitles: any[] }) {
      setSubtitles(subtitles);
    }
    function onErrorMsg(msg: string) {
      setError(msg);
    }
    function onBuffering({ waiting }: { waiting: string[] }) {
      setBufferingWaiting(waiting || []);
    }
    function onBufferingSync({ enabled }: { enabled: boolean }) {
      setBufferingSync(!!enabled);
    }
    function onCountdown({ startsAt, username }: { startsAt: number; username?: string }) {
      setCountdown({ startsAt, username });
    }
    function onVideoExpired({ id }: { id: string }) {
      setVideos((vs) => vs.filter((v) => v.id !== id));
    }

    // If the socket is already connected (common — it's a page-lifetime
    // singleton reused across navigation), "connect" won't fire again, so
    // kick off the initial load directly. Every future reconnect is still
    // covered by the "connect" listener below.
    if (socket.connected) onConnect();

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.io.on("reconnect_attempt", onReconnectAttempt);
    socket.on("presence:update", onPresence);
    socket.on("room:kicked", onKicked);
    socket.on("room:locked", onLocked);
    socket.on("host:changed", onHostChanged);
    socket.on("playback:sync", onSync);
    socket.on("videos:changed", onVideosChanged);
    socket.on("subtitles:changed", onSubtitlesChanged);
    socket.on("error:message", onErrorMsg);
    socket.on("playback:buffering", onBuffering);
    socket.on("room:bufferingSync", onBufferingSync);
    socket.on("playback:countdown", onCountdown);
    socket.on("videos:expired", onVideoExpired);

    return () => {
      cancelled = true;
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.io.off("reconnect_attempt", onReconnectAttempt);
      socket.off("presence:update", onPresence);
      socket.off("room:kicked", onKicked);
      socket.off("room:locked", onLocked);
      socket.off("host:changed", onHostChanged);
      socket.off("playback:sync", onSync);
      socket.off("videos:changed", onVideosChanged);
      socket.off("subtitles:changed", onSubtitlesChanged);
      socket.off("error:message", onErrorMsg);
      socket.off("playback:buffering", onBuffering);
      socket.off("room:bufferingSync", onBufferingSync);
      socket.off("playback:countdown", onCountdown);
      socket.off("videos:expired", onVideoExpired);
    };
  }, [roomId]);

  // Countdown overlay ticker.
  useEffect(() => {
    if (!countdown) return;
    const tick = () => {
      const left = Math.ceil((countdown.startsAt - Date.now()) / 1000);
      setCountdownLeft(left);
      if (left <= 0) setCountdown(null);
    };
    tick();
    const t = setInterval(tick, 200);
    return () => clearInterval(t);
  }, [countdown]);

  // Fetch the playback URL for the active video: a short-lived presigned R2
  // URL in cloud mode (streams straight from Cloudflare), the local stream
  // endpoint otherwise. Refreshed before expiry so a long movie never dies
  // mid-playback on an expired signature.
  useEffect(() => {
    if (!roomId || !currentVideoId) {
      setCloudUrl(null);
      return;
    }
    const current = videos.find((v) => v.id === currentVideoId);
    const group = current?.group_key ? videos.filter((v) => v.group_key === current.group_key) : current ? [current] : [];
    const targetId =
      localVariantId && group.some((v) => v.id === localVariantId) ? localVariantId : currentVideoId;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    async function fetchUrl() {
      try {
        const res = await api.playbackUrl(roomId!, targetId);
        if (cancelled) return;
        setCloudUrl({ videoId: targetId, url: res.relative ? `${API_ROOT}${res.url}` : res.url });
        if (res.expiresAt) {
          const refreshIn = Math.max(60000, res.expiresAt - Date.now() - 10 * 60 * 1000);
          timer = setTimeout(fetchUrl, refreshIn);
        }
      } catch {
        if (!cancelled) setCloudUrl(null); // fall back to the stream endpoint
      }
    }
    fetchUrl();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [roomId, currentVideoId, localVariantId, videos]);

  if (loading) {
    return (
      <div className="min-h-screen grid place-items-center">
        <div className="w-8 h-8 rounded-full border-2 border-violet-500 border-t-transparent animate-spin" />
      </div>
    );
  }

  if (error && !room) {
    return (
      <div className="min-h-screen grid place-items-center px-4">
        <div className="glass rounded-2xl p-8 text-center max-w-sm">
          <p className="text-rose-300 mb-4">{error}</p>
          <button onClick={() => navigate("/")} className="text-violet-400 text-sm font-medium">
            ← Back to dashboard
          </button>
        </div>
      </div>
    );
  }

  const isHost = user?.id === room.hostId;
  const currentVideo = videos.find((v) => v.id === currentVideoId);
  // Other audio-language files grouped with the currently-playing one (see
  // PlaylistPanel — files named Movie.eng.mp4 / Movie.spa.mp4 etc. share a
  // group_key). Picking one is a purely local choice: it swaps which file
  // *you* stream while staying on the same synced play/pause/position as
  // everyone else, never touching the room's shared currentVideoId.
  const groupVariants = currentVideo?.group_key
    ? videos.filter((v) => v.group_key === currentVideo.group_key)
    : currentVideo
    ? [currentVideo]
    : [];
  const activeVariantId =
    localVariantId && groupVariants.some((v) => v.id === localVariantId) ? localVariantId : currentVideoId;
  const activeVideo = videos.find((v) => v.id === activeVariantId) || currentVideo;
  const streamUrl = activeVideo
    ? cloudUrl && cloudUrl.videoId === activeVideo.id
      ? cloudUrl.url
      : api.videoStreamUrl(roomId!, activeVideo.id)
    : null;
  const videoUrl = localFile && streamUrl ? localFile.url : streamUrl;

  // Average bitrate of the current video (file size ÷ length), for comparing
  // against the measured connection speed.
  const neededMbps =
    activeVideo && videoDuration > 0 ? (activeVideo.size_bytes * 8) / videoDuration / 1e6 : null;

  // Subtitles whose filename lines up with this movie (any audio-language
  // variant of it) come first. Every other subtitle in the room is still
  // selectable beneath them, so a filename mismatch never leaves you stuck.
  const matchedSubs = subtitles.filter((s) => groupVariants.some((v) => subtitleMatchesVideo(s, v)));
  const otherSubs = subtitles.filter((s) => !matchedSubs.includes(s));
  const subtitleOptions = [
    ...matchedSubs.map((s) => ({
      id: s.id,
      label: s.language_label || s.language || "Subtitles",
      url: api.subtitleVttUrl(roomId!, s.id, subtitleOffset),
    })),
    ...otherSubs.map((s) => ({
      id: s.id,
      label: `${s.language_label || "Subtitles"} · ${s.original_name}`,
      url: api.subtitleVttUrl(roomId!, s.id, subtitleOffset),
    })),
  ];
  // Default to the best matching subtitle (English first) until the viewer chooses.
  const preferredSub = matchedSubs.find((s) => s.language === "eng" || s.language === "en") || matchedSubs[0];
  const activeSubtitleId =
    localSubtitleId === undefined
      ? preferredSub?.id ?? null
      : localSubtitleId && subtitles.some((s) => s.id === localSubtitleId)
      ? localSubtitleId
      : null;

  return (
    <div className="min-h-screen">
      <Navbar />

      {connStatus !== "connected" && (
        <div
          className={`text-center text-xs py-1.5 ${
            connStatus === "reconnecting" ? "bg-amber-500/15 text-amber-300" : "bg-rose-500/15 text-rose-300"
          }`}
        >
          {connStatus === "reconnecting"
            ? "🟠 Reconnecting… you'll resync automatically once it's back"
            : "🔴 Disconnected — trying to reconnect"}
        </div>
      )}

      <main className="max-w-7xl mx-auto px-5 py-6">
        <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
          <div>
            <h1 className="font-display text-lg font-semibold flex items-center gap-2">
              {room.name}
              {room.isLocked && <span className="text-xs text-rose-300">🔒 Locked</span>}
            </h1>
            <p className="text-xs text-slate-500">
              Room ID <span className="font-mono text-slate-400">{room.id}</span> ·{" "}
              <button onClick={() => setShowInvite(true)} className="text-violet-400 hover:text-violet-300">
                Invite friends (link + QR)
              </button>
            </p>
          </div>
          <button
            onClick={() => navigate("/")}
            className="text-xs px-3 py-1.5 rounded-lg border border-white/10 text-slate-300 hover:bg-white/5 transition"
          >
            ← Dashboard
          </button>
        </div>

        <div className="flex gap-2 mb-4 flex-wrap">
          <button
            onClick={() => document.getElementById("playlist-panel")?.scrollIntoView({ behavior: "smooth", block: "start" })}
            className="text-xs px-3 py-1.5 rounded-lg border border-white/10 text-slate-300 hover:bg-white/5 transition"
          >
            📂 Playlist / upload
          </button>
          <button
            onClick={() => socket.emit("playback:requestSync")}
            className="text-xs px-3 py-1.5 rounded-lg border border-white/10 text-slate-300 hover:bg-white/5 transition"
            title="Pull the current video and playback position from the server — use this if things look out of sync"
          >
            🔄 Sync now
          </button>
          {isHost && currentVideo && (
            <button
              onClick={() => socket.emit("playback:countdown", {})}
              className="text-xs px-3 py-1.5 rounded-lg bg-gradient-to-r from-violet-600 to-azure-600 font-medium hover:brightness-110 transition"
              title="Pause everyone, count 3-2-1, then start together"
            >
              ▶ Start together
            </button>
          )}
          <button
            onClick={() => isHost && socket.emit("room:bufferingSync", { enabled: !bufferingSync })}
            disabled={!isHost}
            className={`text-xs px-3 py-1.5 rounded-lg border transition ${
              bufferingSync
                ? "border-emerald-500/40 text-emerald-300"
                : "border-white/10 text-slate-400"
            } ${isHost ? "hover:bg-white/5" : "cursor-default"}`}
            title={
              isHost
                ? "When on, if someone's video buffers, everyone pauses and resumes together"
                : "Buffering sync (host can change this)"
            }
          >
            {bufferingSync ? "⏸ Buffering sync on" : "⏸ Buffering sync off"}
          </button>
          <button
            onClick={() => setShowTvModal(true)}
            className="text-xs px-3 py-1.5 rounded-lg border border-white/10 text-slate-300 hover:bg-white/5 transition"
            title="Link an Android TV to this room without signing in on the TV"
          >
            📺 Connect a TV
          </button>
          <button
            onClick={runSpeedTest}
            disabled={testing}
            className="text-xs px-3 py-1.5 rounded-lg border border-white/10 text-slate-300 hover:bg-white/5 transition disabled:opacity-60"
            title="Measure your download speed from the host — tells you whether buffering is a slow connection or something else"
          >
            {testing ? "Testing…" : "📶 Test connection"}
          </button>
          {currentVideo && (
            <button
              onClick={() => ownCopyInput.current?.click()}
              className="text-xs px-3 py-1.5 rounded-lg border border-white/10 text-slate-300 hover:bg-white/5 transition"
              title="Pick the same movie file from your own device. Nothing streams from the host; only play/pause/position stay in sync."
            >
              💾 Play my own copy
            </button>
          )}
          <input
            ref={ownCopyInput}
            type="file"
            accept="video/*,.mkv"
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.[0]) handleOwnCopy(e.target.files[0]);
              e.target.value = "";
            }}
          />
        </div>

        {speed && (
          <div className="mb-4 text-xs text-slate-300 bg-white/5 border border-white/10 rounded-lg px-3 py-2">
            {speed.mbps < 0 ? (
              "Speed test failed — the host may be unreachable."
            ) : (
              <>
                Download speed from the host: <b>{speed.mbps.toFixed(1)} Mbps</b>.
                {neededMbps ? (
                  <>
                    {" "}
                    This video averages about <b>{neededMbps.toFixed(1)} Mbps</b> —{" "}
                    {speed.mbps >= neededMbps * 1.5
                      ? "your connection should handle it."
                      : speed.mbps >= neededMbps
                      ? "borderline; expect some buffering."
                      : "too slow to stream smoothly. Use 💾 Play my own copy, or have the host re-encode it smaller."}
                  </>
                ) : (
                  " Start the video to compare it against the video's bitrate."
                )}
              </>
            )}
          </div>
        )}

        {localFile && (
          <div className="mb-4 flex items-center justify-between gap-3 text-xs text-emerald-200 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
            <span className="truncate">
              💾 Playing from your device: {localFile.name}. Only play/pause/position are synced, so it must be the exact same file as the host's.
            </span>
            <button onClick={clearLocalFile} className="shrink-0 underline">
              Switch back to streaming
            </button>
          </div>
        )}

        {showTvModal && (
          <ConnectTvModal roomId={room.id} onClose={() => setShowTvModal(false)} onConnected={() => setShowTvModal(false)} />
        )}

        {bufferingWaiting.length > 0 && (
          <div className="mb-4 text-center text-sm text-amber-200 bg-amber-500/10 border border-amber-500/25 rounded-xl px-4 py-2.5 animate-fade-in-up">
            ⏳ Waiting for {bufferingWaiting.join(", ")} to buffer… everyone resumes together.
          </div>
        )}

        <div className={`grid gap-5 ${theater ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-[1fr_340px]"}`}>
          <div className="space-y-4">
            <div ref={stageRef} className="relative">
              <VideoPlayer
                videoUrl={videoUrl}
                isHost={isHost}
                socket={socket}
                initialState={playbackSnapshot}
                theater={theater}
                onToggleTheater={() => setTheater((t) => !t)}
                isFullscreen={isFullscreen}
                onToggleFullscreen={toggleFullscreen}
                variants={
                  groupVariants.length > 1
                    ? groupVariants.map((v) => ({ id: v.id, label: v.language_label || v.language || v.original_name }))
                    : undefined
                }
                activeVariantId={activeVariantId ?? undefined}
                onSelectVariant={setLocalVariantId}
                subtitles={subtitleOptions.length > 0 ? subtitleOptions : undefined}
                activeSubtitleId={activeSubtitleId}
                onSelectSubtitle={setLocalSubtitleId}
                subtitleOffset={subtitleOffset}
                onSubtitleOffset={setSubtitleOffset}
                onDuration={setVideoDuration}
                bufferingSyncEnabled={bufferingSync}
              />

              {currentVideo && <Reactions socket={socket} />}

              {countdown && countdownLeft > 0 && (
                <div className="absolute inset-0 z-40 grid place-items-center bg-black/55 pointer-events-none">
                  <div className="text-center">
                    <div key={countdownLeft} className="countdown-pop font-display text-8xl font-bold text-white drop-shadow-[0_4px_24px_rgba(139,92,246,0.8)]">
                      {countdownLeft}
                    </div>
                    <p className="text-sm text-slate-300 mt-2">
                      Starting together{countdown.username ? ` — ${countdown.username}` : ""} 🍿
                    </p>
                  </div>
                </div>
              )}

              {isFullscreen && (
                <>
                  {showFsChat ? (
                    <FloatingChatOverlay
                      key={`fs-${chatReloadKey}`}
                      socket={socket}
                      initialMessages={messages}
                      currentUserId={user!.id}
                      onClose={() => setShowFsChat(false)}
                    />
                  ) : (
                    <button
                      onClick={() => setShowFsChat(true)}
                      className="absolute bottom-4 left-4 z-50 text-white/70 hover:text-white text-xl"
                      style={{ textShadow: "0 1px 3px rgba(0,0,0,0.95), 0 1px 10px rgba(0,0,0,0.7)" }}
                      title="Show chat"
                    >
                      💬
                    </button>
                  )}
                </>
              )}
            </div>
            <div id="playlist-panel">
              <PlaylistPanel
                roomId={room.id}
                videos={videos}
                subtitles={subtitles}
                currentVideoId={currentVideoId}
                isHost={isHost}
                socket={socket}
                onVideosChanged={setVideos}
                onSubtitlesChanged={setSubtitles}
              />
            </div>
          </div>

          <div className="space-y-4 flex flex-col lg:h-[calc(100vh-160px)]">
            <MembersPanel
              members={members}
              online={online}
              hostId={room.hostId}
              currentUserId={user!.id}
              socket={socket}
              isLocked={room.isLocked}
              onLockToggle={() => socket.emit("host:lock", { locked: !room.isLocked })}
            />
            <VideoChatPanel socket={socket} currentUserId={user!.id} members={members} />
            <div className="flex-1 min-h-[360px]">
              <Chat key={chatReloadKey} socket={socket} initialMessages={messages} currentUserId={user!.id} />
            </div>
          </div>
        </div>
      </main>

      {showInvite && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/70 backdrop-blur-sm px-4"
          onClick={() => setShowInvite(false)}
        >
          <div className="glass rounded-3xl p-6 w-full max-w-sm text-center animate-fade-in-up" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-display text-lg font-semibold mb-1">Invite friends 🍿</h2>
            <p className="text-xs text-slate-400 mb-4">
              Scan with a phone camera, or send the link. Room code{" "}
              <span className="font-mono text-slate-200">{room.id}</span>
            </p>
            <div className="inline-block bg-white rounded-2xl p-3 mb-4">
              <QRCodeSVG value={`${window.location.origin}/room/${room.id}`} size={176} />
            </div>
            <div className="flex gap-2">
              <input
                readOnly
                value={`${window.location.origin}/room/${room.id}`}
                className="flex-1 min-w-0 bg-ink-800/80 border border-white/10 rounded-lg px-3 py-2 text-xs text-slate-300"
                onFocus={(e) => e.target.select()}
              />
              <button
                onClick={async () => {
                  await navigator.clipboard.writeText(`${window.location.origin}/room/${room.id}`);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                }}
                className="px-3 py-2 rounded-lg bg-gradient-to-r from-violet-600 to-azure-600 text-xs font-medium shrink-0"
              >
                {copied ? "Copied ✓" : "Copy link"}
              </button>
            </div>
            <button onClick={() => setShowInvite(false)} className="mt-4 text-xs text-slate-400 hover:text-slate-200">
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
