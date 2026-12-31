import "dotenv/config";
import express from "express";
import http from "http";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { Server } from "socket.io";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";

import authRoutes from "./routes/auth.js";
import roomRoutes from "./routes/rooms.js";
import videoRoutes from "./routes/videos.js";
import turnRoutes from "./routes/turn.js";
import tvRoutes from "./routes/tv.js";
import speedtestRoutes from "./routes/speedtest.js";
import { attachSocket } from "./socket.js";
import { setIO } from "./realtime.js";
import { dbReady, dbMode } from "./db.js";
import { storageMode } from "./lib/storage.js";
import { startCleanupJob } from "./lib/cleanup.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const server = http.createServer(app);
// Comma-separated list, e.g. "https://syncstream.vercel.app,http://localhost:5173"
const CLIENT_ORIGINS = (process.env.CLIENT_ORIGIN || "http://localhost:5173")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
const corsOrigin = (origin, cb) => {
  // No Origin header = same-origin / curl / TV browser — allow.
  if (!origin || CLIENT_ORIGINS.includes(origin)) return cb(null, true);
  cb(new Error(`Origin ${origin} not allowed by CORS`));
};

const io = new Server(server, {
  cors: { origin: corsOrigin, credentials: true },
  maxHttpBufferSize: 1e6,
  // Generous timeouts so a brief WiFi hiccup, laptop sleep, or a tunnel blip
  // during a long movie doesn't get treated as a dead connection and kill
  // the socket outright — the client's own reconnect + resync logic handles
  // the rest once the network is actually back.
  pingInterval: 25000,
  pingTimeout: 60000,
});

app.set("trust proxy", 1);
app.use(helmet({ crossOriginResourcePolicy: false }));
app.use(cors({ origin: corsOrigin, credentials: true }));
app.use(cookieParser());
app.use(express.json({ limit: "1mb" }));

// Basic rate limiting — protects auth endpoints from brute force, and the
// API generally from abuse. Tune per-route limits for production.
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });
// Video streaming is excluded from the general API limit: a player that is
// seeking or re-buffering over a slow link legitimately sends many range
// requests, and counting them against 300/min made playback stall with 429s.
// Streams get their own much higher ceiling instead.
const isStream = (req) => req.path.endsWith("/stream");
const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false, skip: isStream });
const streamLimiter = rateLimit({ windowMs: 60 * 1000, max: 3000, standardHeaders: true, legacyHeaders: false, skip: (req) => !isStream(req) });

app.use("/api/auth", authLimiter, authRoutes);
app.use("/api/rooms", apiLimiter, roomRoutes);
app.use("/api/videos", apiLimiter, streamLimiter, videoRoutes);
app.use("/api/speedtest", apiLimiter, speedtestRoutes);
// The TV status endpoint is polled every couple of seconds while a pairing
// code is on screen, so it gets its own limiter with enough headroom.
const tvLimiter = rateLimit({ windowMs: 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false });
app.use("/api", apiLimiter, turnRoutes);
app.use("/api/tv", tvLimiter, tvRoutes);

app.get("/api/health", (req, res) =>
  res.json({ ok: true, service: "syncstream-server", db: dbMode, storage: storageMode() })
);

// Single-server mode: if a built frontend exists at ../public (copied from
// client/dist), serve it directly. This lets the whole app run from one
// process/port on your own machine — handy for tunneling with ngrok/Cloudflare
// Tunnel instead of deploying frontend and backend separately.
const PUBLIC_DIR = path.join(__dirname, "..", "public");
if (fs.existsSync(path.join(PUBLIC_DIR, "index.html"))) {
  app.use(express.static(PUBLIC_DIR));
  app.get(/^(?!\/api|\/socket\.io).*/, (req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, "index.html"));
  });
  console.log("Serving built frontend from /public alongside the API.");
}

attachSocket(io);
setIO(io);

const PORT = process.env.PORT || 4000;
// Schema/migrations (local SQLite or Turso) must finish before we accept
// traffic; a failure here should be loud, not a half-working server.
dbReady
  .then(() => {
    startCleanupJob();
    server.listen(PORT, () => {
      console.log(
        `SyncStream server listening on http://localhost:${PORT} (db=${dbMode}, storage=${storageMode()})`
      );
    });
  })
  .catch((err) => {
    console.error("Database initialization failed:", err);
    process.exit(1);
  });
