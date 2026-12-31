import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

export default function Login() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await login(identifier, password);
      navigate("/");
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen grid place-items-center px-4 py-10 cinema-bg">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 mb-3">
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-br from-violet-500 to-azure-500 shadow-glow grid place-items-center text-lg">▶</div>
            <span className="font-display text-xl font-semibold tracking-tight">SyncStream</span>
          </div>
          <p className="text-slate-400 text-sm">Sign in to rejoin your watch rooms</p>
        </div>

        <form onSubmit={handleSubmit} className="glass rounded-3xl p-6 animate-fade-in-up shadow-glow">
          {error && (
            <div className="mb-4 text-sm text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <label className="block text-xs font-medium text-slate-400 mb-1.5">Username or email</label>
          <input
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            className="w-full mb-4 bg-ink-800/80 border border-white/10 rounded-lg px-3 py-2.5 text-sm outline-none focus:border-violet-500/60 focus:ring-1 focus:ring-violet-500/40 transition"
            placeholder="harish"
            required
          />

          <label className="block text-xs font-medium text-slate-400 mb-1.5">Password</label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full mb-2 bg-ink-800/80 border border-white/10 rounded-lg px-3 py-2.5 text-sm outline-none focus:border-violet-500/60 focus:ring-1 focus:ring-violet-500/40 transition"
            placeholder="••••••••"
            required
          />

          <div className="text-right mb-5">
            <Link to="/forgot-password" className="text-xs text-violet-400 hover:text-violet-300">
              Forgot password?
            </Link>
          </div>

          <button
            disabled={busy}
            className="w-full py-2.5 rounded-lg bg-gradient-to-r from-violet-600 to-azure-600 font-medium text-sm hover:brightness-110 active:brightness-95 transition disabled:opacity-60"
          >
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>

        <p className="text-center text-sm text-slate-400 mt-5">
          New here?{" "}
          <Link to="/register" className="text-violet-400 hover:text-violet-300 font-medium">
            Create an account
          </Link>
        </p>
      </div>
    </div>
  );
}
