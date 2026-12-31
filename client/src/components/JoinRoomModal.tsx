import { useState } from "react";
import { api } from "../lib/api";

export default function JoinRoomModal({
  onClose,
  onJoined,
}: {
  onClose: () => void;
  onJoined: (roomId: string) => void;
}) {
  const [roomId, setRoomId] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await api.joinRoom(roomId.trim().toUpperCase(), password || undefined);
      onJoined(res.room.id);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-30 bg-black/60 backdrop-blur-sm grid place-items-center px-4" onClick={onClose}>
      <div className="glass rounded-2xl p-6 w-full max-w-sm animate-fade-in-up" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-display text-lg font-semibold mb-4">Join a watch room</h3>
        <form onSubmit={handleSubmit}>
          {error && (
            <div className="mb-4 text-sm text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <label className="block text-xs font-medium text-slate-400 mb-1.5">Room ID or invite code</label>
          <input
            value={roomId}
            onChange={(e) => setRoomId(e.target.value)}
            className="w-full mb-4 bg-ink-800/80 border border-white/10 rounded-lg px-3 py-2.5 text-sm outline-none focus:border-violet-500/60 focus:ring-1 focus:ring-violet-500/40 transition uppercase tracking-wider"
            placeholder="ABC123"
            required
          />

          <label className="block text-xs font-medium text-slate-400 mb-1.5">Password (if required)</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full mb-5 bg-ink-800/80 border border-white/10 rounded-lg px-3 py-2.5 text-sm outline-none focus:border-violet-500/60 focus:ring-1 focus:ring-violet-500/40 transition"
            placeholder="Leave empty if none"
          />

          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-2.5 rounded-lg border border-white/10 text-sm text-slate-300 hover:bg-white/5 transition"
            >
              Cancel
            </button>
            <button
              disabled={busy}
              className="flex-1 py-2.5 rounded-lg bg-gradient-to-r from-violet-600 to-azure-600 font-medium text-sm hover:brightness-110 transition disabled:opacity-60"
            >
              {busy ? "Joining…" : "Join room"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
