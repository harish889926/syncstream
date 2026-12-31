import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";

export default function ForgotPassword() {
  const [step, setStep] = useState<"request" | "reset">("request");
  const [email, setEmail] = useState("");
  const [resetToken, setResetToken] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function handleRequest(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const res = await api.forgotPassword(email);
      setMessage(res.message);
      if (res.resetToken) {
        setResetToken(res.resetToken);
        setStep("reset");
      }
    } catch (err: any) {
      setError(err.message);
    }
  }

  async function handleReset(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const res = await api.resetPassword(resetToken, newPassword);
      setMessage(res.message);
    } catch (err: any) {
      setError(err.message);
    }
  }

  return (
    <div className="min-h-screen grid place-items-center px-4">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 mb-3">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-violet-500 to-azure-500 shadow-glow" />
            <span className="font-display text-xl font-semibold tracking-tight">SyncStream</span>
          </div>
          <p className="text-slate-400 text-sm">Reset your password</p>
        </div>

        <div className="glass rounded-2xl p-6 animate-fade-in-up">
          {error && (
            <div className="mb-4 text-sm text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
              {error}
            </div>
          )}
          {message && (
            <div className="mb-4 text-sm text-violet-300 bg-violet-500/10 border border-violet-500/20 rounded-lg px-3 py-2">
              {message}
            </div>
          )}

          {step === "request" ? (
            <form onSubmit={handleRequest}>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">Email</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full mb-5 bg-ink-800/80 border border-white/10 rounded-lg px-3 py-2.5 text-sm outline-none focus:border-violet-500/60 focus:ring-1 focus:ring-violet-500/40 transition"
                placeholder="you@example.com"
                required
              />
              <button className="w-full py-2.5 rounded-lg bg-gradient-to-r from-violet-600 to-azure-600 font-medium text-sm hover:brightness-110 transition">
                Send reset instructions
              </button>
            </form>
          ) : (
            <form onSubmit={handleReset}>
              <label className="block text-xs font-medium text-slate-400 mb-1.5">New password</label>
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className="w-full mb-5 bg-ink-800/80 border border-white/10 rounded-lg px-3 py-2.5 text-sm outline-none focus:border-violet-500/60 focus:ring-1 focus:ring-violet-500/40 transition"
                placeholder="At least 8 characters"
                required
                minLength={8}
              />
              <button className="w-full py-2.5 rounded-lg bg-gradient-to-r from-violet-600 to-azure-600 font-medium text-sm hover:brightness-110 transition">
                Update password
              </button>
            </form>
          )}
        </div>

        <p className="text-center text-sm text-slate-400 mt-5">
          <Link to="/login" className="text-violet-400 hover:text-violet-300 font-medium">
            Back to sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
