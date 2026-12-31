import { useState } from "react";
import { api } from "../lib/api";

export default function ConnectTvModal({
  roomId,
  onClose,
  onConnected,
}: {
  roomId: string;
  onClose: () => void;
  onConnected: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await api.tvActivate(code.trim().toUpperCase(), roomId);
      setSuccess(res.message);
      setTimeout(onConnected, 1500);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-30 bg-black/60 backdrop-blur-sm grid place-items-center px-4" onClick={onClose}>
      <div className="glass rounded-2xl p-6 w-full max-w-sm animate-fade-in-up" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-display text-lg font-semibold mb-1">Connect a TV</h3>
        <p className="text-xs text-slate-400 mb-4">
          On your Android TV's browser, open <code className="text-slate-300">{window.location.origin}/tv</code> — it
          shows a 6-character code. Enter it below to connect that TV to this room, with no sign-in on the TV itself.
        </p>
        <form onSubmit={handleSubmit}>
          {error && (
            <div className="mb-4 text-sm text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
              {error}
            </div>
          )}
          {success && (
            <div className="mb-4 text-sm text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
              {success}
            </div>
          )}

          <label className="block text-xs font-medium text-slate-400 mb-1.5">Code shown on the TV</label>
          <input
            value={code}
            onChange={(e) => setCode(e.target.value)}
            className="w-full mb-5 bg-ink-800/80 border border-white/10 rounded-lg px-3 py-2.5 text-lg text-center outline-none focus:border-violet-500/60 focus:ring-1 focus:ring-violet-500/40 transition uppercase tracking-[0.3em]"
            placeholder="ABCDEF"
            maxLength={6}
            required
            disabled={!!success}
          />

          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 py-2.5 rounded-lg border border-white/10 text-sm text-slate-300 hover:bg-white/5 transition"
            >
              {success ? "Close" : "Cancel"}
            </button>
            {!success && (
              <button
                disabled={busy}
                className="flex-1 py-2.5 rounded-lg bg-gradient-to-r from-violet-600 to-azure-600 font-medium text-sm hover:brightness-110 transition disabled:opacity-60"
              >
                {busy ? "Connecting…" : "Connect"}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
