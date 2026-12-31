import { Socket } from "socket.io-client";

type Member = { id: string; username: string; avatar_color: string; role: string };
type Presence = { userId: string; username: string; avatarColor: string };

export default function MembersPanel({
  members,
  online,
  hostId,
  currentUserId,
  socket,
  onLockToggle,
  isLocked,
}: {
  members: Member[];
  online: Presence[];
  hostId: string;
  currentUserId: string;
  socket: Socket;
  onLockToggle: () => void;
  isLocked: boolean;
}) {
  const isHost = currentUserId === hostId;
  const onlineIds = new Set(online.map((o) => o.userId));

  return (
    <div className="glass rounded-2xl p-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="font-display text-sm font-semibold">
          Members <span className="text-slate-500">({online.length} online)</span>
        </h3>
        {isHost && (
          <button
            onClick={onLockToggle}
            className={`text-[11px] px-2 py-1 rounded-md border transition ${
              isLocked ? "border-rose-500/40 text-rose-300 bg-rose-500/10" : "border-white/10 text-slate-400 hover:bg-white/5"
            }`}
          >
            {isLocked ? "🔒 Locked" : "🔓 Lock room"}
          </button>
        )}
      </div>

      <div className="space-y-2 max-h-56 overflow-y-auto">
        {members.map((m) => (
          <div key={m.id} className="flex items-center justify-between group">
            <div className="flex items-center gap-2">
              <div className="relative">
                <div
                  className="w-7 h-7 rounded-full grid place-items-center text-[10px] font-semibold"
                  style={{ backgroundColor: m.avatar_color }}
                >
                  {m.username.slice(0, 2).toUpperCase()}
                </div>
                <span
                  className={`absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border-2 border-ink-900 ${
                    onlineIds.has(m.id) ? "bg-emerald-400" : "bg-slate-600"
                  }`}
                />
              </div>
              <div>
                <p className="text-sm text-slate-200 leading-tight">{m.username}</p>
                {m.id === hostId && <p className="text-[10px] text-violet-400 leading-tight">Host</p>}
              </div>
            </div>

            {isHost && m.id !== currentUserId && (
              <div className="opacity-0 group-hover:opacity-100 transition flex gap-1">
                <button
                  title="Transfer host"
                  onClick={() => socket.emit("host:transfer", { userId: m.id })}
                  className="text-xs px-1.5 py-0.5 rounded hover:bg-white/10"
                >
                  👑
                </button>
                <button
                  title="Kick"
                  onClick={() => socket.emit("host:kick", { userId: m.id })}
                  className="text-xs px-1.5 py-0.5 rounded hover:bg-white/10"
                >
                  🚪
                </button>
                <button
                  title="Ban"
                  onClick={() => socket.emit("host:ban", { userId: m.id })}
                  className="text-xs px-1.5 py-0.5 rounded hover:bg-white/10"
                >
                  ⛔
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
