import { useEffect, useRef, useState } from "react";
import { Socket } from "socket.io-client";

type ChatMsg = {
  id: string;
  body: string;
  createdAt: number;
  userId: string;
  username: string;
  avatarColor: string;
};

const FADE_AFTER_MS = 7000;
const MAX_VISIBLE = 4;

const TEXT_SHADOW = "0 1px 3px rgba(0,0,0,0.95), 0 1px 10px rgba(0,0,0,0.7)";

export default function FloatingChatOverlay({
  socket,
  initialMessages,
  currentUserId,
  onClose,
}: {
  socket: Socket;
  initialMessages: ChatMsg[];
  currentUserId: string;
  onClose: () => void;
}) {
  const [visible, setVisible] = useState<ChatMsg[]>(() => initialMessages.slice(-MAX_VISIBLE));
  const [draft, setDraft] = useState("");
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  function scheduleFade(id: string) {
    timers.current[id] = setTimeout(() => {
      setVisible((prev) => prev.filter((m) => m.id !== id));
      delete timers.current[id];
    }, FADE_AFTER_MS);
  }

  useEffect(() => {
    // Give the seeded history a fade timer too, so it doesn't linger forever.
    initialMessages.slice(-MAX_VISIBLE).forEach((m) => scheduleFade(m.id));

    function onMessage(msg: ChatMsg) {
      setVisible((prev) => [...prev.slice(-(MAX_VISIBLE - 1)), msg]);
      scheduleFade(msg.id);
    }
    socket.on("chat:message", onMessage);
    return () => {
      socket.off("chat:message", onMessage);
      Object.values(timers.current).forEach(clearTimeout);
      timers.current = {};
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [socket]);

  function send(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    socket.emit("chat:message", { body: draft });
    setDraft("");
  }

  return (
    <div className="absolute bottom-4 left-4 z-50 max-w-[65%] sm:max-w-[45%]">
      {/* Messages float directly over the video with no background box —
          pointer-events-none so they never block clicks/taps on the video
          underneath. Only the input below is actually interactive. */}
      <div className="flex flex-col gap-1 mb-1.5 pointer-events-none">
        {visible.map((m) => (
          <div key={m.id} className="text-sm leading-snug break-words animate-fade-in-up" style={{ textShadow: TEXT_SHADOW }}>
            <span className="font-semibold" style={{ color: m.avatarColor }}>
              {m.username}:{" "}
            </span>
            <span className="text-white">{m.body}</span>
          </div>
        ))}
      </div>

      <form onSubmit={send} className="flex items-center gap-1.5 pointer-events-auto">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Message…"
          className="w-40 bg-black/30 border-b border-white/40 px-1.5 py-1 text-xs text-white placeholder-white/50 outline-none focus:border-white/80 transition"
          style={{ textShadow: TEXT_SHADOW }}
        />
        <button
          onClick={onClose}
          type="button"
          className="text-white/70 hover:text-white text-xs leading-none"
          style={{ textShadow: TEXT_SHADOW }}
          title="Hide chat"
        >
          ✕
        </button>
      </form>
    </div>
  );
}
