import { useEffect, useRef, useState } from "react";
import { Socket } from "socket.io-client";

const EMOJIS = ["❤️", "😂", "😮", "😢", "👏", "🔥", "🍿", "😍"];

type Floating = { id: string; emoji: string; username?: string; left: number; drift: number };

// Emoji reactions that float up over the video for everyone in the room.
// Lives inside the fullscreen stage, so reactions show in fullscreen too.
export default function Reactions({ socket }: { socket: Socket }) {
  const [floating, setFloating] = useState<Floating[]>([]);
  const counter = useRef(0);

  useEffect(() => {
    function onReaction(r: { id: string; emoji: string; username?: string }) {
      const item: Floating = {
        id: r.id || `r${counter.current++}`,
        emoji: r.emoji,
        username: r.username,
        left: 6 + Math.random() * 82,
        drift: Math.random() * 60 - 30,
      };
      setFloating((f) => [...f.slice(-24), item]);
      setTimeout(() => setFloating((f) => f.filter((x) => x.id !== item.id)), 3200);
    }
    socket.on("reaction", onReaction);
    return () => {
      socket.off("reaction", onReaction);
    };
  }, [socket]);

  return (
    <>
      <div className="absolute inset-0 overflow-hidden pointer-events-none z-30">
        {floating.map((f) => (
          <div
            key={f.id}
            className="reaction-float absolute bottom-16 flex flex-col items-center"
            style={{ left: `${f.left}%`, ["--drift" as any]: `${f.drift}px` }}
          >
            <span className="text-3xl drop-shadow-[0_2px_8px_rgba(0,0,0,0.8)]">{f.emoji}</span>
            {f.username && (
              <span className="text-[10px] text-white/80" style={{ textShadow: "0 1px 3px rgba(0,0,0,0.9)" }}>
                {f.username}
              </span>
            )}
          </div>
        ))}
      </div>
      <div className="absolute bottom-20 right-3 z-40 flex gap-1 rounded-full bg-black/45 backdrop-blur px-2 py-1.5">
        {EMOJIS.map((e) => (
          <button
            key={e}
            onClick={() => socket.emit("reaction", { emoji: e })}
            className="text-lg leading-none hover:scale-125 active:scale-95 transition"
            title={`React ${e}`}
          >
            {e}
          </button>
        ))}
      </div>
    </>
  );
}
