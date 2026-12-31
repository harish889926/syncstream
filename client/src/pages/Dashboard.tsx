import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../lib/api";
import Navbar from "../components/Navbar";
import CreateRoomModal from "../components/CreateRoomModal";
import JoinRoomModal from "../components/JoinRoomModal";
import { useAuth } from "../context/AuthContext";

type RoomSummary = {
  id: string;
  name: string;
  hostId: string;
  isPublic: boolean;
  hasPassword: boolean;
  isLocked: boolean;
  memberCount: number;
};

export default function Dashboard() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [myRooms, setMyRooms] = useState<RoomSummary[]>([]);
  const [publicRooms, setPublicRooms] = useState<RoomSummary[]>([]);
  const [showCreate, setShowCreate] = useState(false);
  const [showJoin, setShowJoin] = useState(false);
  const [loading, setLoading] = useState(true);

  async function refresh() {
    const res = await api.listRooms();
    setMyRooms(res.myRooms);
    setPublicRooms(res.publicRooms);
    setLoading(false);
  }

  useEffect(() => {
    refresh();
  }, []);

  return (
    <div className="min-h-screen">
      <Navbar />
      <main className="max-w-6xl mx-auto px-5 py-10">
        <section className="relative overflow-hidden rounded-3xl border border-white/10 bg-gradient-to-br from-violet-600/25 via-ink-800 to-azure-600/20 px-6 py-8 sm:px-10 sm:py-10 mb-10 animate-fade-in-up">
          <div className="absolute -right-10 -top-16 text-[180px] leading-none opacity-10 select-none pointer-events-none">🎬</div>
          <p className="text-[11px] uppercase tracking-[0.25em] text-violet-300 mb-2">SyncStream</p>
          <h1 className="font-display text-3xl sm:text-4xl font-bold tracking-tight max-w-xl">
            Movie night, perfectly in sync.
          </h1>
          <p className="text-slate-300/90 text-sm sm:text-base mt-3 max-w-xl">
            Welcome back, {user?.username}. Upload once, share the room link, and watch together —
            play, pause and reactions stay synced for everyone, wherever they are.
          </p>
        </section>
        <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
          <div>
            <h2 className="font-display text-xl font-semibold tracking-tight">Your watch parties</h2>
            <p className="text-slate-400 text-sm mt-1">Jump into a room or start a new one.</p>
          </div>
          <div className="flex gap-2">
            <button
              onClick={() => setShowJoin(true)}
              className="px-4 py-2 rounded-lg border border-white/10 text-sm text-slate-200 hover:bg-white/5 transition"
            >
              Join room
            </button>
            <button
              onClick={() => setShowCreate(true)}
              className="px-4 py-2 rounded-lg bg-gradient-to-r from-violet-600 to-azure-600 text-sm font-medium hover:brightness-110 transition"
            >
              + Create room
            </button>
          </div>
        </div>

        <section className="mb-10">
          <h2 className="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-3">Your rooms</h2>
          {loading ? (
            <div className="text-slate-500 text-sm">Loading rooms…</div>
          ) : myRooms.length === 0 ? (
            <div className="glass rounded-3xl p-10 text-center">
              <div className="text-5xl mb-3">🍿</div>
              <p className="text-slate-200 font-medium">No rooms yet</p>
              <p className="text-slate-400 text-sm mt-1 mb-5">Create your first watch party and invite your friends with a link or QR code.</p>
              <button
                onClick={() => setShowCreate(true)}
                className="px-4 py-2 rounded-lg bg-gradient-to-r from-violet-600 to-azure-600 text-sm font-medium hover:brightness-110 transition"
              >
                + Create your first room
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {myRooms.map((room) => (
                <RoomCard key={room.id} room={room} onClick={() => navigate(`/room/${room.id}`)} />
              ))}
            </div>
          )}
        </section>

        {publicRooms.length > 0 && (
          <section>
            <h2 className="text-sm font-semibold text-slate-400 uppercase tracking-wider mb-3">
              Public rooms you can join
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {publicRooms.map((room) => (
                <RoomCard
                  key={room.id}
                  room={room}
                  onClick={async () => {
                    if (room.hasPassword) {
                      setShowJoin(true);
                      return;
                    }
                    await api.joinRoom(room.id);
                    navigate(`/room/${room.id}`);
                  }}
                />
              ))}
            </div>
          </section>
        )}
      </main>

      {showCreate && (
        <CreateRoomModal onClose={() => setShowCreate(false)} onCreated={(id) => navigate(`/room/${id}`)} />
      )}
      {showJoin && (
        <JoinRoomModal onClose={() => setShowJoin(false)} onJoined={(id) => navigate(`/room/${id}`)} />
      )}
    </div>
  );
}

function RoomCard({ room, onClick }: { room: RoomSummary; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="glass rounded-3xl p-5 text-left hover:border-violet-500/40 hover:-translate-y-1 hover:shadow-glow transition group overflow-hidden"
    >
      <div className="flex items-start justify-between mb-3">
        <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-violet-500/30 to-azure-500/30 grid place-items-center text-lg">
          🎬
        </div>
        <div className="flex gap-1">
          {room.isLocked && <span className="text-[10px] px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300">Locked</span>}
          {room.hasPassword && <span className="text-[10px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300">🔒</span>}
          <span className="text-[10px] px-2 py-0.5 rounded-full bg-white/5 text-slate-400">
            {room.isPublic ? "Public" : "Private"}
          </span>
        </div>
      </div>
      <h3 className="font-display font-semibold text-base group-hover:text-violet-300 transition">{room.name}</h3>
      <p className="text-xs text-slate-500 mt-1">
        {room.memberCount} member{room.memberCount === 1 ? "" : "s"} · ID {room.id}
      </p>
    </button>
  );
}
