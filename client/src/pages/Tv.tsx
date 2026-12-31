import { useEffect, useRef, useState } from "react";
import { api, setToken } from "../lib/api";

export default function Tv() {
  const [code, setCode] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "waiting" | "connecting" | "expired" | "error">("loading");
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  async function requestCode() {
    setStatus("loading");
    try {
      const res = await api.tvStart();
      setCode(res.code);
      setStatus("waiting");
    } catch {
      setStatus("error");
    }
  }

  useEffect(() => {
    requestCode();
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, []);

  useEffect(() => {
    if (!code || status !== "waiting") return;

    pollRef.current = setInterval(async () => {
      try {
        const res = await api.tvStatus(code);
        if (res.status === "active" && res.token && res.roomId) {
          setStatus("connecting");
          if (pollRef.current) clearInterval(pollRef.current);
          setToken(res.token);
          // Full navigation (not client-side routing) so the app boots fresh
          // and AuthProvider picks up the newly stored token from scratch.
          window.location.href = `/room/${res.roomId}`;
        } else if (res.status === "expired") {
          setStatus("expired");
          if (pollRef.current) clearInterval(pollRef.current);
        }
      } catch {
        // Transient network hiccup — just try again next tick.
      }
    }, 2000);

    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [code, status]);

  return (
    <div className="min-h-screen grid place-items-center px-8">
      <div className="text-center max-w-xl">
        <div className="inline-flex items-center gap-3 mb-10">
          <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-violet-500 to-azure-500 shadow-glow" />
          <span className="font-display text-3xl font-semibold tracking-tight">SyncStream</span>
        </div>

        {status === "loading" && (
          <div className="w-12 h-12 mx-auto rounded-full border-4 border-violet-500 border-t-transparent animate-spin" />
        )}

        {(status === "waiting" || status === "connecting") && code && (
          <>
            <p className="text-slate-300 text-xl mb-6">
              On your phone or computer, open the room and choose “Connect a TV”, then enter this code:
            </p>
            <div className="glass rounded-3xl px-12 py-10 mb-6 inline-block">
              <span className="font-display text-7xl font-bold tracking-[0.2em] text-violet-300">{code}</span>
            </div>
            <p className="text-slate-500 text-lg">
              {status === "connecting" ? "Connected! Loading the room…" : "Waiting for a device to connect…"}
            </p>
          </>
        )}

        {status === "expired" && (
          <>
            <p className="text-slate-300 text-xl mb-6">This code expired before anyone connected.</p>
            <button
              onClick={requestCode}
              autoFocus
              className="px-8 py-4 rounded-xl bg-gradient-to-r from-violet-600 to-azure-600 text-xl font-medium"
            >
              Get a new code
            </button>
          </>
        )}

        {status === "error" && (
          <>
            <p className="text-rose-300 text-xl mb-6">Couldn't reach the server. Check the connection and try again.</p>
            <button
              onClick={requestCode}
              autoFocus
              className="px-8 py-4 rounded-xl bg-gradient-to-r from-violet-600 to-azure-600 text-xl font-medium"
            >
              Try again
            </button>
          </>
        )}
      </div>
    </div>
  );
}
