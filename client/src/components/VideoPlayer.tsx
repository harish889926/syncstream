import { useEffect, useRef, useState } from "react";
import { Socket } from "socket.io-client";

type PlaybackState = { playing: boolean; time: number; rate: number; updatedAt: number };

// Below this drift, do nothing — normal network/timer jitter, not worth
// reacting to.
const IGNORE_DRIFT_SECONDS = 0.75;
// Beyond this drift, just snap — no point easing into a huge gap.
const HARD_SEEK_SECONDS = 2.5;
const CATCHUP_RATE_DELTA = 0.15;
const CATCHUP_DURATION_MS = 1500;

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export default function VideoPlayer({
  videoUrl,
  isHost,
  socket,
  initialState,
  theater,
  onToggleTheater,
  isFullscreen,
  onToggleFullscreen,
  variants,
  activeVariantId,
  onSelectVariant,
  subtitles,
  activeSubtitleId,
  onSelectSubtitle,
  onDuration,
  subtitleOffset = 0,
  onSubtitleOffset,
  bufferingSyncEnabled = true,
}: {
  videoUrl: string | null;
  isHost: boolean;
  socket: Socket;
  initialState: PlaybackState;
  theater: boolean;
  onToggleTheater: () => void;
  // Fullscreen is controlled by the parent (Room.tsx) now, not this
  // component — it needs to fullscreen a wrapper that also contains the
  // chat overlay, not just the video itself.
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  // Audio-language variants of the current movie (separate files grouped by
  // filename, e.g. Movie.eng.mp4 / Movie.spa.mp4) — purely a local choice,
  // never synced to other viewers. Omitted/empty when there's only one.
  variants?: { id: string; label: string }[];
  activeVariantId?: string;
  onSelectVariant?: (id: string) => void;
  // Subtitle options for the current movie (also purely local — each viewer
  // picks their own, or none). null/undefined activeSubtitleId means "off".
  subtitles?: { id: string; label: string; url: string }[];
  activeSubtitleId?: string | null;
  onSelectSubtitle?: (id: string | null) => void;
  // Reported once metadata loads, so the parent can compare the video's
  // average bitrate against a measured connection speed.
  onDuration?: (seconds: number) => void;
  // Seconds to shift subtitles by (positive = later), for files that are
  // slightly out of step with this particular cut of the movie.
  subtitleOffset?: number;
  onSubtitleOffset?: (seconds: number) => void;
  // Buffering sync: if this player stalls >2s mid-playback, tell the room so
  // everyone pauses together ("Waiting for <name>…") and resumes together.
  bufferingSyncEnabled?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const suppressEmit = useRef(false);
  // True while the user has the progress bar actively grabbed — incoming
  // sync events are deferred until they let go, so remote updates don't
  // fight a drag in progress.
  const scrubbingRef = useRef(false);
  const pendingSyncRef = useRef<PlaybackState | null>(null);
  const catchupTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Always holds the most recent playback state we know about, updated by
  // every "playback:sync" event — used to re-align the <video> element
  // whenever it (re)loads, including after leaving and rejoining a room.
  const latestState = useRef<PlaybackState>(initialState);

  const [playing, setPlaying] = useState(initialState.playing);
  const [current, setCurrent] = useState(initialState.time);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(initialState.rate || 1);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [showAudioMenu, setShowAudioMenu] = useState(false);
  const [showSubMenu, setShowSubMenu] = useState(false);
  // Without these a stalled or unplayable video was just a black box with no
  // hint whether it was loading slowly or could never play.
  const [buffering, setBuffering] = useState(false);
  const stallTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bufferingReportedRef = useRef(false);
  const lastBufferingReportRef = useRef(0);

  function handleStall() {
    setBuffering(true);
    if (!bufferingSyncEnabled || bufferingReportedRef.current) return;
    if (!latestState.current.playing || scrubbingRef.current) return;
    if (Date.now() - lastBufferingReportRef.current < 8000) return; // anti-thrash cooldown
    if (stallTimerRef.current) clearTimeout(stallTimerRef.current);
    stallTimerRef.current = setTimeout(() => {
      const v = videoRef.current;
      if (!v || v.readyState >= 3) return; // recovered on its own
      bufferingReportedRef.current = true;
      lastBufferingReportRef.current = Date.now();
      socket.emit("playback:buffering", { buffering: true, time: v.currentTime });
    }, 2000);
  }
  function handleReady() {
    setBuffering(false);
    if (stallTimerRef.current) {
      clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    if (bufferingReportedRef.current) {
      bufferingReportedRef.current = false;
      socket.emit("playback:buffering", { buffering: false });
    }
  }
  // If buffering sync is switched off while we're the one holding the room,
  // release it immediately.
  useEffect(() => {
    if (!bufferingSyncEnabled && bufferingReportedRef.current) handleReady();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bufferingSyncEnabled]);
  const [mediaError, setMediaError] = useState("");
  const [cueText, setCueText] = useState("");
  const [subError, setSubError] = useState("");
  useEffect(() => {
    setBuffering(false);
    setMediaError("");
  }, [videoUrl]);
  const trackRef = useRef<HTMLTrackElement>(null);
  // Controls used to reveal on :hover only, which never fires on touch
  // screens or TV remotes. Now they show on any interaction (click, touch,
  // keypress — TV D-pad input arrives as keydown) and auto-hide after a few
  // idle seconds while playing, like YouTube/Netflix. Always visible while
  // paused so a first-time TV viewer isn't staring at a frozen frame.
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideControlsTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  function wakeControls() {
    setControlsVisible(true);
    if (hideControlsTimeout.current) clearTimeout(hideControlsTimeout.current);
    hideControlsTimeout.current = setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) setControlsVisible(false);
    }, 3000);
  }

  function projectedTime(state: PlaybackState) {
    const elapsed = state.playing ? (Date.now() - state.updatedAt) / 1000 : 0;
    return state.time + elapsed * (state.rate || 1);
  }

  function clearCatchup() {
    if (catchupTimeoutRef.current) {
      clearTimeout(catchupTimeoutRef.current);
      catchupTimeoutRef.current = null;
    }
  }

  function applyStateToVideo(state: PlaybackState) {
    const v = videoRef.current;
    if (!v) return;
    if (scrubbingRef.current) {
      // Don't fight an active drag — remember it and apply once they let go.
      pendingSyncRef.current = state;
      return;
    }

    suppressEmit.current = true;
    const target = projectedTime(state);
    const diff = target - v.currentTime;
    const absDiff = Math.abs(diff);
    const baseRate = state.rate || 1;

    clearCatchup();

    if (absDiff > HARD_SEEK_SECONDS) {
      // Big drift (a fresh load, a real seek, first sync after rejoining) —
      // no point easing into it, just snap.
      v.currentTime = target;
      v.playbackRate = baseRate;
    } else if (absDiff > IGNORE_DRIFT_SECONDS) {
      // Small-to-medium drift, likely just network latency variance — catch
      // up smoothly by nudging speed for a moment rather than jumping.
      v.playbackRate = baseRate + (diff > 0 ? CATCHUP_RATE_DELTA : -CATCHUP_RATE_DELTA);
      catchupTimeoutRef.current = setTimeout(() => {
        if (videoRef.current) videoRef.current.playbackRate = baseRate;
        catchupTimeoutRef.current = null;
      }, CATCHUP_DURATION_MS);
    } else {
      v.playbackRate = baseRate;
    }

    if (state.playing) v.play().catch(() => {});
    else v.pause();
    setRate(baseRate);
    setPlaying(state.playing);
    setCurrent(v.currentTime);
    setTimeout(() => (suppressEmit.current = false), 150);
  }

  // Apply authoritative sync events from the server — anyone's play/pause/
  // seek/rate/video-change action, or the catch-up snapshot for a (re)join.
  useEffect(() => {
    const applySync = (state: PlaybackState) => {
      latestState.current = state;
      applyStateToVideo(state);
    };
    socket.on("playback:sync", applySync);
    return () => {
      socket.off("playback:sync", applySync);
    };
  }, [socket]);

  // Whenever the <video> element gets a new source — first load, switching
  // videos, or coming back to this room after leaving — the browser resets
  // it to time 0/paused. Re-apply whatever the room's actual state is as
  // soon as we have metadata to seek against.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onTime = () => !suppressEmit.current && !scrubbingRef.current && setCurrent(v.currentTime);
    const onLoaded = () => {
      setDuration(v.duration || 0);
      if (v.duration) onDuration?.(v.duration);
      applyStateToVideo(latestState.current);
    };
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("loadedmetadata", onLoaded);
    return () => {
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("loadedmetadata", onLoaded);
    };
  }, [videoUrl]);

  // Subtitles are drawn by us (track mode "hidden" stops the browser drawing
  // them) so they sit above our controls bar instead of underneath it, grow
  // in fullscreen/TV, and look the same everywhere. The browser still loads
  // and times the cues, so seeking anywhere — or the room jumping position —
  // shows the line that belongs at that moment.
  const activeSubtitleUrl = subtitles?.find((s) => s.id === activeSubtitleId)?.url ?? null;
  useEffect(() => {
    setCueText("");
    setSubError("");
    const el = trackRef.current;
    const tt = el?.track;
    if (!activeSubtitleId || !el || !tt) return;
    tt.mode = "hidden";
    const v = videoRef.current;
    const update = () => {
      const cues = tt.activeCues;
      if (!cues || cues.length === 0) {
        setCueText("");
        return;
      }
      const parts: string[] = [];
      for (let i = 0; i < cues.length; i++) parts.push((cues[i] as VTTCue).text);
      setCueText(parts.join("\n").replace(/<[^>]+>/g, "").replace(/\{\\an?\d+\}/g, "").trim());
    };
    tt.addEventListener("cuechange", update);
    el.addEventListener("load", update);
    v?.addEventListener("seeked", update);
    update();
    return () => {
      tt.removeEventListener("cuechange", update);
      el.removeEventListener("load", update);
      v?.removeEventListener("seeked", update);
    };
  }, [activeSubtitleId, activeSubtitleUrl]);

  useEffect(() => {
    return () => {
      clearCatchup();
      if (hideControlsTimeout.current) clearTimeout(hideControlsTimeout.current);
    };
  }, []);

  // Keep controls up while paused; re-arm auto-hide once playing.
  useEffect(() => {
    if (!playing) {
      setControlsVisible(true);
      if (hideControlsTimeout.current) clearTimeout(hideControlsTimeout.current);
    } else {
      wakeControls();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing]);

  function emit(event: string, payload: any) {
    if (suppressEmit.current) return;
    socket.emit(event, payload);
  }

  function togglePlay() {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play();
      setPlaying(true);
      emit("playback:play", { time: v.currentTime });
    } else {
      v.pause();
      setPlaying(false);
      emit("playback:pause", { time: v.currentTime });
    }
  }

  function seekTo(time: number) {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = time;
    setCurrent(time);
    emit("playback:seek", { time });
  }

  // Progress-bar dragging: update the visual position and the video's local
  // playback continuously (feels responsive), but don't hit the network on
  // every tick — only the final position, once the user lets go, actually
  // gets sent and synced to everyone else. This is what was causing the
  // constant forward jumps and stutter during scrubbing.
  function scrubPreview(time: number) {
    const v = videoRef.current;
    if (!v) return;
    scrubbingRef.current = true;
    v.currentTime = time;
    setCurrent(time);
  }

  function commitScrub(time: number) {
    scrubbingRef.current = false;
    seekTo(time);
    if (pendingSyncRef.current) {
      const pending = pendingSyncRef.current;
      pendingSyncRef.current = null;
      applyStateToVideo(pending);
    }
  }

  function skip(delta: number) {
    const v = videoRef.current;
    if (!v) return;
    seekTo(Math.max(0, Math.min(duration, v.currentTime + delta)));
  }

  function changeRate(newRate: number) {
    const v = videoRef.current;
    if (!v) return;
    v.playbackRate = newRate;
    setRate(newRate);
    setShowSpeedMenu(false);
    emit("playback:rate", { rate: newRate });
  }

  function toggleMute() {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setMuted(v.muted);
  }

  async function togglePiP() {
    const v = videoRef.current;
    if (!v) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch {
      /* PiP unsupported — ignore */
    }
  }

  // Keyboard shortcuts: space = play/pause, arrows = seek, m = mute, f = fullscreen, t = theater
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.code === "ArrowRight") skip(10);
      else if (e.code === "ArrowLeft") skip(-10);
      else if (e.key.toLowerCase() === "m") toggleMute();
      else if (e.key.toLowerCase() === "f") onToggleFullscreen();
      else if (e.key.toLowerCase() === "t") onToggleTheater();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function fmt(t: number) {
    if (!isFinite(t) || t < 0) t = 0;
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const s = Math.floor(t % 60);
    return h > 0
      ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
      : `${m}:${String(s).padStart(2, "0")}`;
  }

  if (!videoUrl) {
    return (
      <div className="aspect-video w-full rounded-2xl glass grid place-items-center text-center px-6">
        <div>
          <div className="text-4xl mb-3">🎥</div>
          <p className="text-slate-300 font-medium">No video selected</p>
          <p className="text-slate-500 text-sm mt-1">
            {isHost ? "Upload or pick a video below to start the party." : "Waiting for someone to pick a video…"}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`relative overflow-hidden bg-black group ${
        isFullscreen ? "w-full h-full" : theater ? "rounded-2xl aspect-[21/9]" : "rounded-2xl aspect-video"
      }`}
      onMouseMove={wakeControls}
      onTouchStart={wakeControls}
      onKeyDown={wakeControls}
    >
      <video
        ref={videoRef}
        src={videoUrl}
        className="w-full h-full object-contain bg-black"
        onVolumeChange={(e) => {
          setVolume(e.currentTarget.volume);
          setMuted(e.currentTarget.muted);
        }}
        onClick={togglePlay}
        onWaiting={handleStall}
        onStalled={handleStall}
        onPlaying={handleReady}
        onCanPlay={handleReady}
        onSeeked={handleReady}
        onError={(e) => {
          handleReady();
          const code = e.currentTarget.error?.code;
          if (code === 4) {
            setMediaError(
              "Your browser can't play this file's format or codec. This is common with HEVC/H.265 video or AC3/DTS audio, especially in MKV files. Re-encode to MP4 (H.264 + AAC) — see the README."
            );
          } else if (code === 3) {
            setMediaError("The browser hit a decoding error in this file. Re-encoding it to MP4 (H.264 + AAC) usually fixes this.");
          } else if (code === 2) {
            setMediaError("The connection to the host dropped while loading the video. Try 🔄 Sync now, or check the host's internet.");
          }
        }}
      >
        {activeSubtitleId &&
          (() => {
            const active = subtitles?.find((s) => s.id === activeSubtitleId);
            if (!active) return null;
            return (
              <track
                ref={trackRef}
                key={`${active.id}|${active.url}`}
                kind="subtitles"
                src={active.url}
                label={active.label}
                onError={() => setSubError("Couldn't load this subtitle file.")}
              />
            );
          })()}
      </video>

      {activeSubtitleId && (cueText || subError) && (
        <div
          className="absolute left-0 right-0 flex justify-center px-6 pointer-events-none transition-all duration-200"
          style={{ bottom: controlsVisible ? "6rem" : "1.5rem" }}
        >
          {subError && !cueText ? (
            <span className="text-xs text-rose-200 bg-black/70 rounded px-2 py-1">{subError}</span>
          ) : (
            <span
              className={`max-w-[85%] text-center text-white bg-black/65 rounded-lg px-3 py-1.5 leading-snug whitespace-pre-line ${
                isFullscreen ? "text-2xl" : "text-base sm:text-lg"
              }`}
              style={{ textShadow: "0 1px 3px rgba(0,0,0,0.9)" }}
            >
              {cueText}
            </span>
          )}
        </div>
      )}

      {(buffering || mediaError) && (
        <div className="absolute inset-0 grid place-items-center pointer-events-none px-6">
          {mediaError ? (
            <p className="max-w-md text-center text-sm text-rose-200 bg-black/70 rounded-xl px-4 py-3">{mediaError}</p>
          ) : (
            <div className="flex flex-col items-center gap-2 bg-black/55 rounded-2xl px-5 py-4">
              <div className="w-8 h-8 rounded-full border-2 border-violet-400 border-t-transparent animate-spin" />
              <span className="text-xs text-slate-200">Buffering…</span>
            </div>
          )}
        </div>
      )}

      {/* Controls bar — every room member can drive playback, it syncs for
          everyone. Shown on any interaction (incl. TV remote D-pad input),
          not :hover only, and kept up while paused. */}
      <div
        className={`absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-4 pt-10 pb-3 transition ${
          controlsVisible ? "opacity-100" : "opacity-0"
        } focus-within:opacity-100`}
      >
        <input
          type="range"
          min={0}
          max={duration || 0}
          step={0.1}
          value={current}
          onChange={(e) => scrubPreview(Number(e.target.value))}
          onMouseUp={(e) => commitScrub(Number((e.target as HTMLInputElement).value))}
          onTouchEnd={(e) => commitScrub(Number((e.target as HTMLInputElement).value))}
          onKeyUp={(e) => commitScrub(Number((e.target as HTMLInputElement).value))}
          className="w-full h-1 mb-3 accent-violet-500 cursor-pointer"
        />
        <div className="flex items-center gap-3 text-slate-200">
          <button onClick={togglePlay} className="text-lg">
            {playing ? "⏸" : "▶️"}
          </button>
          <button onClick={() => skip(-10)} className="text-sm">
            ⏪ 10
          </button>
          <button onClick={() => skip(10)} className="text-sm">
            10 ⏩
          </button>

          <button onClick={toggleMute} className="text-sm">
            {muted || volume === 0 ? "🔇" : "🔊"}
          </button>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => {
              const v = videoRef.current;
              if (!v) return;
              v.volume = Number(e.target.value);
              v.muted = false;
            }}
            className="w-20 h-1 accent-azure-500"
          />

          <span className="text-xs text-slate-400 tabular-nums ml-1">
            {fmt(current)} / {fmt(duration)}
          </span>

          <div className="flex-1" />

          {subtitles && subtitles.length > 0 && (
            <div className="relative">
              <button
                onClick={() => setShowSubMenu((s) => !s)}
                className={`text-xs px-2 py-1 rounded border ${
                  activeSubtitleId ? "border-violet-500/50 text-violet-300" : "border-white/15"
                }`}
                title="Subtitles"
              >
                💬 {activeSubtitleId ? subtitles.find((s) => s.id === activeSubtitleId)?.label || "CC" : "CC"}
              </button>
              {showSubMenu && (
                <div className="absolute bottom-full mb-2 right-0 glass rounded-lg p-1 min-w-[120px]">
                  <button
                    onClick={() => {
                      onSelectSubtitle?.(null);
                      setShowSubMenu(false);
                    }}
                    className={`block w-full text-left text-xs px-2 py-1 rounded hover:bg-white/10 whitespace-nowrap ${
                      !activeSubtitleId ? "text-violet-400" : "text-slate-300"
                    }`}
                  >
                    {!activeSubtitleId ? "✓ " : ""}Off
                  </button>
                  {subtitles.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => {
                        onSelectSubtitle?.(s.id);
                        setShowSubMenu(false);
                      }}
                      className={`block w-full text-left text-xs px-2 py-1 rounded hover:bg-white/10 whitespace-nowrap ${
                        s.id === activeSubtitleId ? "text-violet-400" : "text-slate-300"
                      }`}
                    >
                      {s.id === activeSubtitleId ? "✓ " : ""}
                      {s.label}
                    </button>
                  ))}
                  {activeSubtitleId && (
                    <div className="mt-1 pt-1 border-t border-white/10 px-1 min-w-[180px]">
                      <p className="text-[10px] text-slate-500 px-1 mb-1">Timing (+ = later)</p>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => onSubtitleOffset?.(Math.round((subtitleOffset - 0.5) * 10) / 10)}
                          className="text-xs px-2 py-0.5 rounded hover:bg-white/10"
                        >
                          −0.5s
                        </button>
                        <span className="text-xs text-slate-300 tabular-nums flex-1 text-center">
                          {subtitleOffset > 0 ? "+" : ""}
                          {subtitleOffset.toFixed(1)}s
                        </span>
                        <button
                          onClick={() => onSubtitleOffset?.(Math.round((subtitleOffset + 0.5) * 10) / 10)}
                          className="text-xs px-2 py-0.5 rounded hover:bg-white/10"
                        >
                          +0.5s
                        </button>
                      </div>
                      {subtitleOffset !== 0 && (
                        <button
                          onClick={() => onSubtitleOffset?.(0)}
                          className="w-full text-[10px] text-slate-400 hover:text-slate-200 mt-1"
                        >
                          Reset timing
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {variants && variants.length > 1 && (
            <div className="relative">
              <button
                onClick={() => setShowAudioMenu((s) => !s)}
                className="text-xs px-2 py-1 rounded border border-white/15"
                title="Audio language"
              >
                🌐 {variants.find((t) => t.id === activeVariantId)?.label || "Audio"}
              </button>
              {showAudioMenu && (
                <div className="absolute bottom-full mb-2 right-0 glass rounded-lg p-1 min-w-[120px]">
                  {variants.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => {
                        onSelectVariant?.(t.id);
                        setShowAudioMenu(false);
                      }}
                      className={`block w-full text-left text-xs px-2 py-1 rounded hover:bg-white/10 whitespace-nowrap ${
                        t.id === activeVariantId ? "text-violet-400" : "text-slate-300"
                      }`}
                    >
                      {t.id === activeVariantId ? "✓ " : ""}
                      {t.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="relative">
            <button
              onClick={() => setShowSpeedMenu((s) => !s)}
              className="text-xs px-2 py-1 rounded border border-white/15"
            >
              {rate}x
            </button>
            {showSpeedMenu && (
              <div className="absolute bottom-full mb-2 right-0 glass rounded-lg p-1 min-w-[70px]">
                {SPEEDS.map((s) => (
                  <button
                    key={s}
                    onClick={() => changeRate(s)}
                    className={`block w-full text-left text-xs px-2 py-1 rounded hover:bg-white/10 ${
                      s === rate ? "text-violet-400" : "text-slate-300"
                    }`}
                  >
                    {s}x
                  </button>
                ))}
              </div>
            )}
          </div>

          <button onClick={onToggleTheater} className="text-sm" title="Theater mode (T)">
            🖵
          </button>
          <button onClick={togglePiP} className="text-sm" title="Picture in picture">
            ⧉
          </button>
          <button onClick={onToggleFullscreen} className="text-sm" title="Fullscreen (F)">
            {isFullscreen ? "⛶ Exit" : "⛶"}
          </button>
        </div>
      </div>
    </div>
  );
}
