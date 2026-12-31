import { useEffect, useRef, useState } from "react";
import { Socket } from "socket.io-client";
import { api } from "../lib/api";

type MemberInfo = { id: string; username: string; avatar_color: string };
type RemoteMediaState = { cameraOn: boolean; micOn: boolean };
type ConnState = "connecting" | "connected" | "failed";

const BASE_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

export default function VideoChatPanel({
  socket,
  currentUserId,
  members,
}: {
  socket: Socket;
  currentUserId: string;
  members: MemberInfo[];
}) {
  const [joined, setJoined] = useState(false);
  const [cameraOn, setCameraOn] = useState(true);
  const [micOn, setMicOn] = useState(true);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [remoteMediaState, setRemoteMediaState] = useState<Record<string, RemoteMediaState>>({});
  const [connStates, setConnStates] = useState<Record<string, ConnState>>({});
  const [error, setError] = useState("");

  const localStreamRef = useRef<MediaStream | null>(null);
  const localVideoRef = useRef<HTMLVideoElement>(null);
  const peersRef = useRef<Record<string, RTCPeerConnection>>({});
  const joinedRef = useRef(false); // mirrors `joined` for use inside socket callbacks
  const iceServersRef = useRef<RTCIceServer[]>(BASE_ICE_SERVERS);

  // Pull TURN credentials once, if the host has configured them (see
  // README). Falls back silently to STUN-only if not configured or if the
  // request fails — the call still works for most network combinations.
  useEffect(() => {
    api
      .turnCredentials()
      .then((res) => {
        if (res.iceServers?.length) {
          iceServersRef.current = [...BASE_ICE_SERVERS, ...res.iceServers];
        }
      })
      .catch(() => {});
  }, []);

  function memberInfo(userId: string) {
    return members.find((m) => m.id === userId);
  }

  function closePeer(userId: string) {
    peersRef.current[userId]?.close();
    delete peersRef.current[userId];
    setRemoteStreams((prev) => {
      const next = { ...prev };
      delete next[userId];
      return next;
    });
    setRemoteMediaState((prev) => {
      const next = { ...prev };
      delete next[userId];
      return next;
    });
    setConnStates((prev) => {
      const next = { ...prev };
      delete next[userId];
      return next;
    });
  }

  function createPeer(peerId: string, isOfferer: boolean) {
    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
    peersRef.current[peerId] = pc;
    setConnStates((prev) => ({ ...prev, [peerId]: "connecting" }));

    localStreamRef.current?.getTracks().forEach((track) => {
      pc.addTrack(track, localStreamRef.current!);
    });

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        socket.emit("webrtc:signal", { toUserId: peerId, signal: { candidate: e.candidate } });
      }
    };

    pc.ontrack = (e) => {
      setRemoteStreams((prev) => ({ ...prev, [peerId]: e.streams[0] }));
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === "connected" || pc.iceConnectionState === "completed") {
        setConnStates((prev) => ({ ...prev, [peerId]: "connected" }));
      } else if (pc.iceConnectionState === "failed") {
        // No direct path and no TURN fallback configured (or TURN also
        // failed) — this is the "I see my own camera but not theirs" case.
        setConnStates((prev) => ({ ...prev, [peerId]: "failed" }));
      }
    };

    pc.onconnectionstatechange = () => {
      if (["closed", "disconnected"].includes(pc.connectionState)) {
        closePeer(peerId);
      }
    };

    if (isOfferer) {
      pc.createOffer()
        .then((offer) => pc.setLocalDescription(offer).then(() => offer))
        .then((offer) => {
          socket.emit("webrtc:signal", { toUserId: peerId, signal: { sdp: offer } });
        });
    }

    return pc;
  }

  // Keep peer connections in sync with who else has the call panel open, and
  // recover if the underlying socket dropped and reconnected mid-call.
  useEffect(() => {
    function onParticipants(userIds: string[]) {
      if (!joinedRef.current) return;
      const others = userIds.filter((id) => id !== currentUserId);

      others.forEach((peerId) => {
        if (peersRef.current[peerId]) return;
        // Deterministic tie-break so only one side sends the offer.
        const isOfferer = currentUserId < peerId;
        createPeer(peerId, isOfferer);
      });

      Object.keys(peersRef.current).forEach((peerId) => {
        if (!others.includes(peerId)) closePeer(peerId);
      });
    }

    function onSignal({ fromUserId, signal }: { fromUserId: string; signal: any }) {
      let pc = peersRef.current[fromUserId];
      if (!pc) pc = createPeer(fromUserId, false);

      if (signal.sdp) {
        pc.setRemoteDescription(new RTCSessionDescription(signal.sdp)).then(() => {
          if (signal.sdp.type === "offer") {
            pc.createAnswer().then((answer) =>
              pc.setLocalDescription(answer).then(() => {
                socket.emit("webrtc:signal", { toUserId: fromUserId, signal: { sdp: answer } });
              })
            );
          }
        });
      } else if (signal.candidate) {
        pc.addIceCandidate(new RTCIceCandidate(signal.candidate)).catch(() => {});
      }
    }

    function onMediaState({ userId, cameraOn: c, micOn: m }: { userId: string; cameraOn: boolean; micOn: boolean }) {
      setRemoteMediaState((prev) => ({ ...prev, [userId]: { cameraOn: c, micOn: m } }));
    }

    // If we were mid-call when the socket dropped, the server already
    // dropped us from media:participants on disconnect (see server socket.js)
    // — so on reconnect we need to actively rejoin, not just wait for an
    // update that isn't coming. Old peer connections from before the drop
    // are stale too; tear them down and let onParticipants rebuild fresh.
    function onConnect() {
      if (!joinedRef.current) return;
      Object.keys(peersRef.current).forEach(closePeer);
      socket.emit("media:join");
      socket.emit("media:state", { cameraOn, micOn });
    }

    socket.on("media:participants", onParticipants);
    socket.on("webrtc:signal", onSignal);
    socket.on("media:state", onMediaState);
    socket.on("connect", onConnect);
    return () => {
      socket.off("media:participants", onParticipants);
      socket.off("webrtc:signal", onSignal);
      socket.off("media:state", onMediaState);
      socket.off("connect", onConnect);
    };
  }, [socket, currentUserId, cameraOn, micOn]);

  useEffect(() => {
    if (localVideoRef.current) localVideoRef.current.srcObject = localStreamRef.current;
  }, [joined]);

  async function joinCall() {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
      localStreamRef.current = stream;
      setJoined(true);
      joinedRef.current = true;
      setCameraOn(true);
      setMicOn(true);
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      socket.emit("media:join");
      socket.emit("media:state", { cameraOn: true, micOn: true });
    } catch (err: any) {
      setError(
        err.name === "NotAllowedError"
          ? "Camera/mic permission was denied — allow access in your browser to join the call."
          : "Couldn't access your camera/mic. Is another app using them?"
      );
    }
  }

  function leaveCall() {
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
    Object.keys(peersRef.current).forEach(closePeer);
    setJoined(false);
    joinedRef.current = false;
    setRemoteStreams({});
    setRemoteMediaState({});
    socket.emit("media:leave");
  }

  function toggleCamera() {
    const next = !cameraOn;
    localStreamRef.current?.getVideoTracks().forEach((t) => (t.enabled = next));
    setCameraOn(next);
    socket.emit("media:state", { cameraOn: next, micOn });
  }

  function toggleMic() {
    const next = !micOn;
    localStreamRef.current?.getAudioTracks().forEach((t) => (t.enabled = next));
    setMicOn(next);
    socket.emit("media:state", { cameraOn, micOn: next });
  }

  // Clean up if the component unmounts (e.g. navigating away) while in a call.
  useEffect(() => {
    return () => {
      if (joinedRef.current) {
        localStreamRef.current?.getTracks().forEach((t) => t.stop());
        Object.values(peersRef.current).forEach((pc) => pc.close());
        socket.emit("media:leave");
      }
    };
  }, [socket]);

  const remoteIds = Object.keys(remoteStreams);

  return (
    <div className="glass rounded-2xl p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-display text-sm font-semibold">Voice & video</h3>
        {joined ? (
          <button
            onClick={leaveCall}
            className="text-[11px] px-2.5 py-1 rounded-md bg-rose-500/15 text-rose-300 font-medium hover:bg-rose-500/25 transition"
          >
            Leave call
          </button>
        ) : (
          <button
            onClick={joinCall}
            className="text-[11px] px-2.5 py-1 rounded-md bg-gradient-to-r from-violet-600 to-azure-600 font-medium"
          >
            📹 Join call
          </button>
        )}
      </div>

      {error && <p className="text-xs text-rose-300 mb-2">{error}</p>}

      {joined && (
        <>
          <div className="grid grid-cols-2 gap-2 mb-3">
            <div className="relative aspect-video rounded-lg overflow-hidden bg-ink-800">
              <video ref={localVideoRef} autoPlay playsInline muted className="w-full h-full object-cover scale-x-[-1]" />
              {!cameraOn && (
                <div className="absolute inset-0 grid place-items-center bg-ink-800 text-xs text-slate-400">
                  Camera off
                </div>
              )}
              <span className="absolute bottom-1 left-1.5 text-[10px] bg-black/60 px-1.5 py-0.5 rounded">You</span>
            </div>

            {Object.keys(connStates)
              .filter((userId) => !remoteStreams[userId])
              .map((userId) => {
                const info = memberInfo(userId);
                const state = connStates[userId];
                return (
                  <div key={userId} className="relative aspect-video rounded-lg overflow-hidden bg-ink-800 grid place-items-center">
                    <div className="text-center px-2">
                      <p className="text-xs text-slate-400">
                        {state === "failed" ? "Couldn't connect" : `Connecting to ${info?.username || "…"}…`}
                      </p>
                      {state === "failed" && (
                        <p className="text-[10px] text-slate-500 mt-1">
                          Likely a NAT/firewall issue — see README "Voice & video call keeps failing between us"
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            {remoteIds.map((userId) => {
              const info = memberInfo(userId);
              const state = remoteMediaState[userId];
              return (
                <div key={userId} className="relative aspect-video rounded-lg overflow-hidden bg-ink-800">
                  {state?.cameraOn === false ? (
                    <div className="w-full h-full grid place-items-center" style={{ backgroundColor: info?.avatar_color || "#333" }}>
                      <span className="text-lg font-semibold text-white/90">
                        {(info?.username || "?").slice(0, 2).toUpperCase()}
                      </span>
                    </div>
                  ) : (
                    <RemoteVideo stream={remoteStreams[userId]} />
                  )}
                  <span className="absolute bottom-1 left-1.5 text-[10px] bg-black/60 px-1.5 py-0.5 rounded">
                    {info?.username || "…"} {state?.micOn === false && "🔇"}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="flex gap-2">
            <button
              onClick={toggleCamera}
              className={`flex-1 text-xs py-1.5 rounded-lg border transition ${
                cameraOn ? "border-white/10 text-slate-200 hover:bg-white/5" : "border-rose-500/40 text-rose-300 bg-rose-500/10"
              }`}
            >
              {cameraOn ? "📹 Camera on" : "📹 Camera off"}
            </button>
            <button
              onClick={toggleMic}
              className={`flex-1 text-xs py-1.5 rounded-lg border transition ${
                micOn ? "border-white/10 text-slate-200 hover:bg-white/5" : "border-rose-500/40 text-rose-300 bg-rose-500/10"
              }`}
            >
              {micOn ? "🎤 Mic on" : "🎤 Mic off"}
            </button>
          </div>
        </>
      )}

      {!joined && <p className="text-[11px] text-slate-500">Join to share your camera and mic with the room.</p>}
    </div>
  );
}

function RemoteVideo({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} autoPlay playsInline className="w-full h-full object-cover" />;
}
