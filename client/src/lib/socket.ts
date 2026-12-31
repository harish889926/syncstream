import { io, Socket } from "socket.io-client";
import { getToken } from "./api";

let socket: Socket | null = null;

// Same idea as api.ts: empty in local dev (proxied by Vite), set to your
// deployed backend's full URL via VITE_API_URL in production.
const SERVER_URL = import.meta.env.VITE_API_URL || "/";

export function getSocket(): Socket {
  // Reuse the existing socket whenever one exists — including while it's
  // mid-reconnect (socket.connected is false during that window). Checking
  // `.connected` here used to abandon a reconnecting socket and spin up a
  // second one on every re-render, fighting the built-in reconnection logic.
  if (socket) return socket;

  socket = io(SERVER_URL, {
    path: "/socket.io",
    auth: { token: getToken() },
    transports: ["websocket", "polling"],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    timeout: 20000,
  });
  return socket;
}

export function disconnectSocket() {
  socket?.disconnect();
  socket = null;
}
