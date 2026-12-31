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

const QUICK_EMOJIS = ["😂", "🔥", "😮", "❤️", "👏", "😢"];

export default function Chat({
  socket,
  initialMessages,
  currentUserId,
}: {
  socket: Socket;
  initialMessages: ChatMsg[];
  currentUserId: string;
}) {
  const [messages, setMessages] = useState<ChatMsg[]>(initialMessages);
  const [draft, setDraft] = useState("");
  const [typingUser, setTypingUser] = useState<string | null>(null);
  const [notices, setNotices] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const typingTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    function onMessage(msg: ChatMsg) {
      setMessages((prev) => [...prev, msg]);
    }
    function onTyping({ username }: { username: string }) {
      setTypingUser(username);
      setTimeout(() => setTypingUser((cur) => (cur === username ? null : cur)), 2000);
    }
    function onNotice({ type, username, locked }: any) {
      const text =
        type === "join"
          ? `${username} joined the room`
          : type === "leave"
          ? `${username} left the room`
          : type === "videoChange"
          ? username
            ? `${username} changed the video`
            : "The video changed"
          : type === "pause"
          ? username
            ? `${username} paused playback`
            : "Playback paused"
          : type === "resume"
          ? username
            ? `${username} resumed playback`
            : "Playback resumed"
          : type === "lock"
          ? locked
            ? "Room locked by host"
            : "Room unlocked"
          : "";
      if (text) setNotices((prev) => [...prev.slice(-30), text]);
    }

    socket.on("chat:message", onMessage);
    socket.on("chat:typing", onTyping);
    socket.on("notice", onNotice);
    return () => {
      socket.off("chat:message", onMessage);
      socket.off("chat:typing", onTyping);
      socket.off("notice", onNotice);
    };
  }, [socket]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, notices]);

  function send(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    socket.emit("chat:message", { body: draft });
    setDraft("");
  }

  function handleTyping(v: string) {
    setDraft(v);
    if (typingTimeout.current) clearTimeout(typingTimeout.current);
    socket.emit("chat:typing");
    typingTimeout.current = setTimeout(() => {}, 1000);
  }

  // Merge chat + system notices into one timeline, ordered by arrival.
  const timeline: { key: string; node: React.ReactNode }[] = [];
  messages.forEach((m) =>
    timeline.push({
      key: m.id,
      node: (
        <div key={m.id} className={`flex gap-2 mb-3 ${m.userId === currentUserId ? "flex-row-reverse" : ""}`}>
          <div
            className="w-7 h-7 rounded-full grid place-items-center text-[10px] font-semibold shrink-0"
            style={{ backgroundColor: m.avatarColor }}
          >
            {m.username.slice(0, 2).toUpperCase()}
          </div>
          <div className={`max-w-[75%] ${m.userId === currentUserId ? "items-end text-right" : ""}`}>
            <div className="flex items-baseline gap-2">
              <span className="text-xs font-medium text-slate-300">{m.username}</span>
              <span className="text-[10px] text-slate-500">
                {new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </span>
            </div>
            <div
              className={`inline-block mt-0.5 px-3 py-1.5 rounded-xl text-sm ${
                m.userId === currentUserId ? "bg-violet-600/80 text-white" : "bg-white/5 text-slate-200"
              }`}
            >
              {m.body}
            </div>
          </div>
        </div>
      ),
    })
  );

  return (
    <div className="glass rounded-2xl flex flex-col h-full">
      <div className="px-4 py-3 border-b border-white/10">
        <h3 className="font-display text-sm font-semibold">Chat</h3>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 min-h-0">
        {notices.slice(-6).map((n, i) => (
          <div key={i} className="text-center text-[11px] text-slate-500 mb-2">
            {n}
          </div>
        ))}
        {timeline.map((t) => t.node)}
        {messages.length === 0 && (
          <p className="text-center text-slate-500 text-xs mt-4">No messages yet. Say hi 👋</p>
        )}
      </div>

      <div className="px-4 py-1 h-4 text-[11px] text-slate-500">{typingUser && `${typingUser} is typing…`}</div>

      <form onSubmit={send} className="px-3 pb-3 pt-1 flex items-center gap-2">
        <div className="flex gap-1">
          {QUICK_EMOJIS.slice(0, 3).map((e) => (
            <button
              key={e}
              type="button"
              onClick={() => setDraft((d) => d + e)}
              className="text-base hover:scale-110 transition"
            >
              {e}
            </button>
          ))}
        </div>
        <input
          value={draft}
          onChange={(e) => handleTyping(e.target.value)}
          placeholder="Send a message…"
          className="flex-1 bg-ink-800/80 border border-white/10 rounded-lg px-3 py-2 text-sm outline-none focus:border-violet-500/60 transition"
        />
        <button className="px-3 py-2 rounded-lg bg-gradient-to-r from-violet-600 to-azure-600 text-sm font-medium">
          Send
        </button>
      </form>
    </div>
  );
}
