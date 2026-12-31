import { useAuth } from "../context/AuthContext";

export default function Navbar() {
  const { user, logout } = useAuth();

  return (
    <header className="sticky top-0 z-20 glass border-x-0 border-t-0">
      <div className="max-w-6xl mx-auto px-5 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-violet-500 to-azure-500 grid place-items-center text-xs shadow-glow">▶</div>
          <span className="font-display text-base font-semibold tracking-tight">Sync<span className="text-violet-400">Stream</span></span>
        </div>
        {user && (
          <div className="flex items-center gap-3">
            <div
              className="w-8 h-8 rounded-full grid place-items-center text-xs font-semibold"
              style={{ backgroundColor: user.avatarColor }}
            >
              {user.username.slice(0, 2).toUpperCase()}
            </div>
            <span className="text-sm text-slate-300 hidden sm:inline">{user.username}</span>
            <button
              onClick={logout}
              className="text-xs px-3 py-1.5 rounded-lg border border-white/10 text-slate-300 hover:bg-white/5 transition"
            >
              Sign out
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
