import { nanoid } from "nanoid";
import db from "./db.js";
import { verifyTokenString } from "./middleware/auth.js";
import { LANGUAGE_LABELS } from "./lib/audioLanguage.js";

function withLanguageLabel(v) {
  return { ...v, language_label: v.language ? LANGUAGE_LABELS[v.language] || v.language : null };
}

async function currentSubtitleList(roomId) {
  return (await db.all("SELECT id, group_key, language, original_name, format, source, storage, expires_at, created_at FROM subtitles WHERE room_id = ? ORDER BY created_at DESC", roomId))
    .map((s) => ({ ...s, language_label: s.language ? LANGUAGE_LABELS[s.language] || s.language : "Subtitles" }));
}

// roomId -> Map<socketId, { userId, username, avatarColor }>
const presence = new Map();
// roomId -> Set<userId> — who currently has their camera/mic call panel open.
// Only these users attempt WebRTC connections with each other; everyone else
// is untouched (no camera permission prompt, no peer connections) unless
// they opt in.
const mediaParticipants = new Map();
// roomId -> { enabled, waiting: Map<userId, username>, autoPaused }
// Buffering sync: when a viewer's player stalls mid-playback, everyone
// pauses ("Waiting for <name>…") and resumes together once they're ready.
// autoPaused remembers that *we* paused for buffering, so a manual host
// pause is never auto-resumed and manual play overrides the wait.
const bufferingRooms = new Map();
// roomId -> timeout for a pending "start together" countdown.
const countdownTimers = new Map();

function bufferingState(roomId) {
  if (!bufferingRooms.has(roomId)) {
    bufferingRooms.set(roomId, { enabled: true, waiting: new Map(), autoPaused: false });
  }
  return bufferingRooms.get(roomId);
}
function cancelCountdown(roomId) {
  const t = countdownTimers.get(roomId);
  if (t) {
    clearTimeout(t);
    countdownTimers.delete(roomId);
  }
}
function clampTime(t) {
  const n = Number(t);
  return Number.isFinite(n) ? Math.max(0, Math.min(n, 24 * 3600)) : 0;
}

async function getRoom(roomId) {
  return await db.get("SELECT * FROM rooms WHERE id = ?", roomId);
}

async function setPlaybackState(roomId, patch) {
  const room = await getRoom(roomId);
  const state = { ...JSON.parse(room.playback_state), ...patch, updatedAt: Date.now() };
  await db.run("UPDATE rooms SET playback_state = ? WHERE id = ?", JSON.stringify(state), roomId);
  return state;
}

async function memberRole(roomId, userId) {
  return (await db.get("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?", roomId, userId))?.role;
}

async function isHost(roomId, userId) {
  const room = await getRoom(roomId);
  return room && room.host_id === userId;
}

function presenceList(roomId) {
  const map = presence.get(roomId);
  if (!map) return [];
  return [...map.values()];
}

function mediaList(roomId) {
  return [...(mediaParticipants.get(roomId) || new Set())];
}

function findSocketIdByUserId(roomId, userId) {
  const entry = [...(presence.get(roomId) || new Map())].find(([, v]) => v.userId === userId);
  return entry?.[0];
}

export function attachSocket(io) {
  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      const payload = verifyTokenString(token);
      socket.user = payload;
      next();
    } catch {
      next(new Error("Authentication failed"));
    }
  });

  io.on("connection", (socket) => {
    let currentRoomId = null;

    socket.on("room:join", async ({ roomId }) => {
      const room = await getRoom(roomId);
      if (!room) return socket.emit("error:message", "Room not found.");

      const membership = await db.get("SELECT * FROM room_members WHERE room_id = ? AND user_id = ?", roomId, socket.user.id);
      if (!membership || membership.banned) {
        return socket.emit("error:message", "You don't have access to this room.");
      }

      currentRoomId = roomId;
      socket.join(roomId);

      // If this user already has another connection in the room (a stale tab,
      // or — the common case — this is an automatic reconnect after a brief
      // network drop), don't spam the room with another "joined" notice.
      const alreadyPresent = presenceList(roomId).some((p) => p.userId === socket.user.id);

      if (!presence.has(roomId)) presence.set(roomId, new Map());
      const user = await db.get("SELECT id, username, avatar_color FROM users WHERE id = ?", socket.user.id);
      presence.get(roomId).set(socket.id, {
        userId: user.id,
        username: user.username,
        avatarColor: user.avatar_color,
      });

      // Send the (re)joiner the current authoritative playback position and
      // the current playlist — this is what makes reconnecting after a
      // network drop actually resync instead of leaving them stuck on
      // whatever they last saw.
      const state = JSON.parse(room.playback_state);
      const elapsed = state.playing ? (Date.now() - state.updatedAt) / 1000 : 0;
      socket.emit("playback:sync", {
        ...state,
        time: state.time + elapsed * (state.rate || 1),
        currentVideoId: room.current_video_id,
      });
      const videos = (await db.all("SELECT id, original_name, mime_type, size_bytes, created_at, source, group_key, language, storage, expires_at FROM videos WHERE room_id = ? ORDER BY created_at DESC", roomId))
        .map(withLanguageLabel);
      socket.emit("videos:changed", { videos });
      socket.emit("subtitles:changed", { subtitles: await currentSubtitleList(roomId) });

      socket.emit("room:bufferingSync", { enabled: bufferingState(roomId).enabled });
      socket.emit("playback:buffering", {
        waiting: [...bufferingState(roomId).waiting.values()],
        autoPaused: bufferingState(roomId).autoPaused,
      });
      io.to(roomId).emit("presence:update", presenceList(roomId));
      if (!alreadyPresent) {
        socket.to(roomId).emit("notice", { type: "join", username: user.username });
      }
    });

    function requireHost(fn) {
      return async (payload) => {
        try {
          if (!currentRoomId || !(await isHost(currentRoomId, socket.user.id))) {
            return socket.emit("error:message", "Only the host can do that.");
          }
          await fn(payload);
        } catch (err) {
          console.error("Socket host handler failed:", err);
          socket.emit("error:message", "Something went wrong. Please try again.");
        }
      };
    }

    // Playback controls are shared by every member in the room — anyone can
    // play/pause/seek/change speed/pick a video, and it syncs for everyone.
    // Only moderation actions (kick/ban/lock/transfer, below) stay host-only.
    function requireInRoom(fn) {
      return async (payload) => {
        try {
          if (!currentRoomId) {
            return socket.emit("error:message", "Join a room first.");
          }
          await fn(payload);
        } catch (err) {
          console.error("Socket handler failed:", err);
          socket.emit("error:message", "Something went wrong. Please try again.");
        }
      };
    }

    async function actorUsername() {
      return (await db.get("SELECT username FROM users WHERE id = ?", socket.user.id))?.username;
    }

    socket.on(
      "playback:play",
      requireInRoom(async ({ time }) => {
        cancelCountdown(currentRoomId);
        const bs = bufferingState(currentRoomId);
        bs.autoPaused = false;
        bs.waiting.clear();
        io.to(currentRoomId).emit("playback:buffering", { waiting: [], autoPaused: false });
        const state = await setPlaybackState(currentRoomId, { playing: true, time: clampTime(time) });
        io.to(currentRoomId).emit("playback:sync", { ...state, currentVideoId: (await getRoom(currentRoomId)).current_video_id });
        io.to(currentRoomId).emit("notice", { type: "resume", username: await actorUsername() });
      })
    );

    socket.on(
      "playback:pause",
      requireInRoom(async ({ time }) => {
        cancelCountdown(currentRoomId);
        // A manual pause wins: never auto-resume from buffering after this.
        bufferingState(currentRoomId).autoPaused = false;
        const state = await setPlaybackState(currentRoomId, { playing: false, time: clampTime(time) });
        io.to(currentRoomId).emit("playback:sync", { ...state, currentVideoId: (await getRoom(currentRoomId)).current_video_id });
        io.to(currentRoomId).emit("notice", { type: "pause", username: await actorUsername() });
      })
    );

    socket.on(
      "playback:seek",
      requireInRoom(async ({ time }) => {
        const state = await setPlaybackState(currentRoomId, { time: clampTime(time) });
        io.to(currentRoomId).emit("playback:sync", { ...state, currentVideoId: (await getRoom(currentRoomId)).current_video_id });
      })
    );

    socket.on(
      "playback:rate",
      requireInRoom(async ({ rate }) => {
        const state = await setPlaybackState(currentRoomId, { rate: Math.min(4, Math.max(0.25, Number(rate) || 1)) });
        io.to(currentRoomId).emit("playback:sync", { ...state, currentVideoId: (await getRoom(currentRoomId)).current_video_id });
      })
    );

    socket.on(
      "playback:changeVideo",
      requireInRoom(async ({ videoId }) => {
        cancelCountdown(currentRoomId);
        const bs = bufferingState(currentRoomId);
        bs.autoPaused = false;
        bs.waiting.clear();
        io.to(currentRoomId).emit("playback:buffering", { waiting: [], autoPaused: false });
        await db.run("UPDATE rooms SET current_video_id = ? WHERE id = ?", videoId, currentRoomId);
        const state = await setPlaybackState(currentRoomId, { playing: false, time: 0 });
        io.to(currentRoomId).emit("playback:sync", { ...state, currentVideoId: videoId });
        io.to(currentRoomId).emit("notice", { type: "videoChange", username: await actorUsername() });
      })
    );

    // Lets a member manually pull the room's current authoritative state —
    // sent only to them, not broadcast — useful if their player or playlist
    // ever looks out of sync with everyone else's.
    socket.on(
      "playback:requestSync",
      requireInRoom(async () => {
        const room = await getRoom(currentRoomId);
        const state = JSON.parse(room.playback_state);
        const elapsed = state.playing ? (Date.now() - state.updatedAt) / 1000 : 0;
        socket.emit("playback:sync", {
          ...state,
          time: state.time + elapsed * (state.rate || 1),
          currentVideoId: room.current_video_id,
        });
        const videos = (await db.all("SELECT id, original_name, mime_type, size_bytes, created_at, source, group_key, language, storage, expires_at FROM videos WHERE room_id = ? ORDER BY created_at DESC", currentRoomId))
          .map(withLanguageLabel);
        socket.emit("videos:changed", { videos });
        socket.emit("subtitles:changed", { subtitles: await currentSubtitleList(currentRoomId) });
      })
    );


    // --- Emoji reactions: float over everyone's video. Allowlisted and
    // rate-limited per socket so it can't be used to spam the room. ---
    const REACTIONS = new Set(["❤️", "😂", "😮", "😢", "👏", "🔥", "🍿", "😍", "👍", "🎉"]);
    let reactionTimes = [];
    socket.on(
      "reaction",
      requireInRoom(async ({ emoji }) => {
        if (!REACTIONS.has(emoji)) return;
        const now = Date.now();
        reactionTimes = reactionTimes.filter((t) => now - t < 5000);
        if (reactionTimes.length >= 12) return;
        reactionTimes.push(now);
        io.to(currentRoomId).emit("reaction", {
          id: nanoid(10),
          emoji,
          userId: socket.user.id,
          username: await actorUsername(),
          createdAt: now,
        });
      })
    );

    // --- Buffering sync ---
    async function broadcastBuffering() {
      const bs = bufferingState(currentRoomId);
      io.to(currentRoomId).emit("playback:buffering", {
        waiting: [...bs.waiting.values()],
        autoPaused: bs.autoPaused,
      });
    }
    async function maybeResumeFromBuffering() {
      const bs = bufferingState(currentRoomId);
      if (!bs.enabled || !bs.autoPaused || bs.waiting.size > 0) return;
      bs.autoPaused = false;
      const room = await getRoom(currentRoomId);
      const prev = JSON.parse(room.playback_state);
      const state = await setPlaybackState(currentRoomId, { playing: true, time: prev.time });
      io.to(currentRoomId).emit("playback:sync", { ...state, currentVideoId: room.current_video_id });
      await broadcastBuffering();
    }

    socket.on(
      "playback:buffering",
      requireInRoom(async ({ buffering, time }) => {
        const bs = bufferingState(currentRoomId);
        if (!bs.enabled) return;
        if (buffering) {
          if (bs.waiting.has(socket.user.id)) return;
          const room = await getRoom(currentRoomId);
          const prev = JSON.parse(room.playback_state);
          // Only pause the room if it was actually playing — a stall while
          // already paused (host pause, countdown) must not fight it.
          if (!prev.playing && !bs.autoPaused) return;
          bs.waiting.set(socket.user.id, (await actorUsername()) || "Someone");
          if (!bs.autoPaused) {
            bs.autoPaused = true;
            const state = await setPlaybackState(currentRoomId, {
              playing: false,
              time: clampTime(time ?? prev.time),
            });
            io.to(currentRoomId).emit("playback:sync", { ...state, currentVideoId: room.current_video_id });
          }
          await broadcastBuffering();
        } else {
          if (!bs.waiting.delete(socket.user.id)) return;
          await broadcastBuffering();
          await maybeResumeFromBuffering();
        }
      })
    );

    // Host toggles buffering sync for the whole room (default on).
    socket.on(
      "room:bufferingSync",
      requireHost(async ({ enabled }) => {
        const bs = bufferingState(currentRoomId);
        bs.enabled = !!enabled;
        if (!bs.enabled) {
          bs.waiting.clear();
          bs.autoPaused = false;
          await broadcastBuffering();
        }
        io.to(currentRoomId).emit("room:bufferingSync", { enabled: bs.enabled });
      })
    );

    // --- Ready-check / countdown start (host) ---
    // Pauses everyone at the current position, shows 3-2-1, then starts
    // playback for the whole room at the same moment.
    socket.on(
      "playback:countdown",
      requireHost(async ({ time } = {}) => {
        cancelCountdown(currentRoomId);
        const room = await getRoom(currentRoomId);
        const prev = JSON.parse(room.playback_state);
        const elapsed = prev.playing ? (Date.now() - prev.updatedAt) / 1000 : 0;
        const startTime = clampTime(time ?? prev.time + elapsed * (prev.rate || 1));
        const state = await setPlaybackState(currentRoomId, { playing: false, time: startTime });
        io.to(currentRoomId).emit("playback:sync", { ...state, currentVideoId: room.current_video_id });
        const startsAt = Date.now() + 3000;
        io.to(currentRoomId).emit("playback:countdown", {
          startsAt,
          time: startTime,
          username: await actorUsername(),
        });
        const roomId = currentRoomId;
        countdownTimers.set(
          roomId,
          setTimeout(async () => {
            countdownTimers.delete(roomId);
            try {
              const r = await getRoom(roomId);
              if (!r) return;
              const st = await setPlaybackState(roomId, { playing: true, time: startTime });
              io.to(roomId).emit("playback:sync", { ...st, currentVideoId: r.current_video_id });
            } catch (err) {
              console.error("Countdown start failed:", err);
            }
          }, 3000)
        );
      })
    );

    socket.on("chat:message", async ({ body }) => {
      if (!currentRoomId || !body?.trim()) return;
      const id = nanoid(12);
      const createdAt = Date.now();
      await db.run("INSERT INTO messages (id, room_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)", id, currentRoomId, socket.user.id, body.trim().slice(0, 1000), createdAt);

      const user = await db.get("SELECT username, avatar_color FROM users WHERE id = ?", socket.user.id);
      io.to(currentRoomId).emit("chat:message", {
        id,
        body: body.trim().slice(0, 1000),
        createdAt,
        userId: socket.user.id,
        username: user.username,
        avatarColor: user.avatar_color,
      });
    });

    socket.on("chat:typing", () => {
      if (!currentRoomId) return;
      const user = presenceList(currentRoomId).find((p) => p.userId === socket.user.id);
      socket.to(currentRoomId).emit("chat:typing", { username: user?.username });
    });

    // --- Voice & video call (WebRTC) ---
    // This server never touches audio/video itself — it's a pure signaling
    // relay. Camera/mic streams flow directly device-to-device once two
    // browsers have exchanged offers/answers/ICE candidates through here.
    socket.on(
      "media:join",
      requireInRoom(async () => {
        if (!mediaParticipants.has(currentRoomId)) mediaParticipants.set(currentRoomId, new Set());
        mediaParticipants.get(currentRoomId).add(socket.user.id);
        io.to(currentRoomId).emit("media:participants", mediaList(currentRoomId));
      })
    );

    socket.on(
      "media:leave",
      requireInRoom(async () => {
        mediaParticipants.get(currentRoomId)?.delete(socket.user.id);
        io.to(currentRoomId).emit("media:participants", mediaList(currentRoomId));
      })
    );

    socket.on(
      "media:state",
      requireInRoom(async ({ cameraOn, micOn }) => {
        socket.to(currentRoomId).emit("media:state", { userId: socket.user.id, cameraOn, micOn });
      })
    );

    // Relays an SDP offer/answer or ICE candidate to one specific peer by
    // user ID. The server never inspects or stores the payload.
    socket.on(
      "webrtc:signal",
      requireInRoom(async ({ toUserId, signal }) => {
        const targetSocketId = findSocketIdByUserId(currentRoomId, toUserId);
        if (targetSocketId) {
          io.to(targetSocketId).emit("webrtc:signal", { fromUserId: socket.user.id, signal });
        }
      })
    );

    // --- Host moderation controls ---
    socket.on(
      "host:kick",
      requireHost(async ({ userId }) => {
        const targetSocketEntry = [...(presence.get(currentRoomId) || new Map())].find(
          ([, v]) => v.userId === userId
        );
        if (targetSocketEntry) {
          io.to(targetSocketEntry[0]).emit("room:kicked", { reason: "Removed by host" });
          io.sockets.sockets.get(targetSocketEntry[0])?.leave(currentRoomId);
          presence.get(currentRoomId)?.delete(targetSocketEntry[0]);
        }
        await db.run("DELETE FROM room_members WHERE room_id = ? AND user_id = ?", currentRoomId, userId);
        io.to(currentRoomId).emit("presence:update", presenceList(currentRoomId));
      })
    );

    socket.on(
      "host:ban",
      requireHost(async ({ userId }) => {
        await db.run("UPDATE room_members SET banned = 1 WHERE room_id = ? AND user_id = ?", currentRoomId, userId);
        const targetSocketEntry = [...(presence.get(currentRoomId) || new Map())].find(
          ([, v]) => v.userId === userId
        );
        if (targetSocketEntry) {
          io.to(targetSocketEntry[0]).emit("room:kicked", { reason: "Banned by host" });
          io.sockets.sockets.get(targetSocketEntry[0])?.leave(currentRoomId);
          presence.get(currentRoomId)?.delete(targetSocketEntry[0]);
        }
        io.to(currentRoomId).emit("presence:update", presenceList(currentRoomId));
      })
    );

    socket.on(
      "host:transfer",
      requireHost(async ({ userId }) => {
        await db.run("UPDATE rooms SET host_id = ? WHERE id = ?", userId, currentRoomId);
        await db.run("UPDATE room_members SET role = 'member' WHERE room_id = ? AND role = 'host'", currentRoomId);
        await db.run("UPDATE room_members SET role = 'host' WHERE room_id = ? AND user_id = ?", currentRoomId, userId);
        io.to(currentRoomId).emit("host:changed", { newHostId: userId });
      })
    );

    socket.on(
      "host:lock",
      requireHost(async ({ locked }) => {
        await db.run("UPDATE rooms SET is_locked = ? WHERE id = ?", locked ? 1 : 0, currentRoomId);
        io.to(currentRoomId).emit("room:locked", { locked });
        io.to(currentRoomId).emit("notice", { type: "lock", locked });
      })
    );

    socket.on("disconnect", async () => {
      if (!currentRoomId) return;
      const user = presenceList(currentRoomId).find((p) => p.userId === socket.user.id);
      presence.get(currentRoomId)?.delete(socket.id);
      io.to(currentRoomId).emit("presence:update", presenceList(currentRoomId));
      if (user) io.to(currentRoomId).emit("notice", { type: "leave", username: user.username });

      // If this was their only connection in the room and they were in the
      // call, drop them from it so the other side tears down the peer link.
      const stillPresent = presenceList(currentRoomId).some((p) => p.userId === socket.user.id);
      if (!stillPresent && bufferingState(currentRoomId).waiting.delete(socket.user.id)) {
        const bs = bufferingState(currentRoomId);
        io.to(currentRoomId).emit("playback:buffering", {
          waiting: [...bs.waiting.values()],
          autoPaused: bs.autoPaused,
        });
        if (bs.enabled && bs.autoPaused && bs.waiting.size === 0) {
          bs.autoPaused = false;
          const room = await getRoom(currentRoomId);
          if (room) {
            const prev = JSON.parse(room.playback_state);
            const state = await setPlaybackState(currentRoomId, { playing: true, time: prev.time });
            io.to(currentRoomId).emit("playback:sync", { ...state, currentVideoId: room.current_video_id });
          }
        }
      }
      if (!stillPresent && mediaParticipants.get(currentRoomId)?.delete(socket.user.id)) {
        io.to(currentRoomId).emit("media:participants", mediaList(currentRoomId));
      }
    });
  });
}
