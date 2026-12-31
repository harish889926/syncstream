# SyncStream v2 — Changelog

Goal: better UI, better functionality, and **completely online** — no PC
running, no `cloudflared`. Upload the movie once with your fast connection;
after that everything lives in free cloud tiers. See **DEPLOY.md** for the
step-by-step go-live guide.

## Architecture (cloud mode)

```
Browser ──upload (presigned multipart, parallel)──▶ Cloudflare R2 (movies)
Browser ◀─stream (presigned GET, range, ₹0 egress)─ R2
Browser ──rooms/sync/chat (Socket.IO)──▶ Render free backend (stateless)
Render  ──accounts/rooms/playlist──▶ Turso (libSQL/SQLite, persistent)
Frontend: Vercel static build (+ PWA manifest/icons)
```

- **Storage layer** (`server/src/lib/storage.js`): R2 via S3 SDK when
  `R2_*` env vars are set, local disk otherwise. Server validates
  extension/mime/size and always chooses object keys. Uploads are verified
  with HeadObject (size must match) before a video row exists. Incomplete
  multipart uploads are aborted on cancel/failure and cleaned up after 24h.
- **Expiry cleanup**: cloud movies/subtitles auto-delete after
  `VIDEO_RETENTION_HOURS` (default 72, `0` = forever) — startup + hourly job.
  Local-library files are never touched.
- **Database** (`server/src/db.js`): async adapter — Turso/libSQL when
  `TURSO_*` is set, local `node:sqlite` file otherwise (`DATA_DIR` env).
  Same SQL both ways; schema + migrations run for both; pre-v2 local DBs
  migrate cleanly. New columns: `videos.storage/object_key/expires_at`,
  `subtitles.storage/object_key/size_bytes/expires_at`, `pending_uploads`
  table for in-flight multipart sessions.
- **Local mode is unchanged**: no cloud env vars = disk uploads,
  local-videos scan, range streaming, SQLite file — exactly v1 behavior.

## New functionality

- **Direct-to-R2 upload UX**: drag-and-drop (multiple files, queued),
  parallel multipart (4 parts, per-part retry with URL refresh), progress
  bar with MB/s + ETA, cancel. Format warning before uploading
  MKV/AVI/MOV ("may not play in browsers; MP4 H.264+AAC safest") with the
  ffmpeg convert command. Local uploads get the same progress UI.
- **Emoji reactions** floating over the video for everyone (allowlisted,
  rate-limited), including in fullscreen.
- **Buffering sync** (default on, host-toggleable): a viewer stalling >2s
  mid-playback pauses the room with "Waiting for \<name\>…"; everyone
  resumes together when they're ready. Manual host pause is never
  auto-resumed; disconnects release the room.
- **Start together**: host clicks, everyone gets a 3-2-1 countdown, playback
  starts synced.
- **Invite link + QR code** modal for joining from a phone.
- **Storage meter** in the playlist (cloud usage vs 10 GB free, retention),
  Cloud/Local badges, file sizes, per-movie expiry countdown.
- **PWA**: manifest, theme color, generated icons — installable on phones.

## UI polish

Cinema-dark redesign touches: Dashboard hero + nicer room cards + empty
states, playlist poster-style rows, tidier room header/toolbar, login/
register polish, navbar logo. Tailwind kept; TV focus-visible behavior and
mobile responsiveness preserved.

## Security / deps

- `multer` upgraded 1.x → 2.x (known CVEs in 1.x).
- Presigned URLs: upload parts ~1h, playback ~6h (configurable), issued
  only after room-membership check; playback URL auto-refreshes before
  expiry. Optional `R2_PUBLIC_BASE_URL` for a public bucket domain.
- CORS accepts a comma-separated `CLIENT_ORIGIN` list.
- No secrets in repo; complete `server/.env.example` + `client/.env.example`.

## Deployment artifacts

- `render.yaml` (free web service, `/api/health`, env placeholders)
- `client/vercel.json` (SPA rewrites)
- `Dockerfile` + `docker-compose.yml` (Oracle/VPS path, persistent volume)
- `DEPLOY.md` — Path A free zero-PC (R2 + CORS JSON, Turso, Render, Vercel,
  env table, verification, honest limits incl. Render sleep), Path B Oracle
  Docker, Path C local.

## Tests

`cd server && npm test` — 13 tests, all passing at handoff:
- Smoke (local mode, real server): health, register/login/me, create room +
  join, storage endpoint, upload, playlist, range stream `206`, subtitle
  upload + SRT→VTT fetch, socket join + playback sync relay, reaction relay,
  buffering pause/resume relay, countdown relay.
- Storage unit tests: validation, object-key safety, part planning,
  retention parsing, and offline presigned part/playback URL generation
  with fake credentials.
- Client: `npm run build` (tsc + vite) passes.

Also verified against local stubs (no real accounts):
- Full R2 multipart flow against a stub S3 endpoint: init → presigned part
  PUTs → complete (HeadObject size check) → presigned playback serving the
  object → storage meter → subtitle put/VTT-from-R2 → abort → delete removes
  the object.
- Turso/libSQL code path via a `file:` libSQL URL (same client code as
  remote): schema/migrations, register, room create/list/detail.
- Pre-v2 local DB migration: old schema gains new columns, rows intact.
- Cloud-mode boot with unreachable R2: health reports `storage:"r2"`,
  upload init fails gracefully with 502, local-disk upload correctly 409s.

**Not verified live** (no credentials at build time): real Cloudflare R2,
remote Turso, Render, Vercel. Those paths are complete and config-driven;
DEPLOY.md step 6 is the verification checklist once accounts exist.

## What Harish must do to go live (Path A)

1. Cloudflare account → R2 bucket `syncstream` + API token + CORS policy
   (exact JSON in DEPLOY.md — `ExposeHeaders: ["ETag"]` is critical).
2. Turso account → database + URL + token.
3. Push this folder to a GitHub repo.
4. Render → New Blueprint from the repo → fill env vars (table in DEPLOY.md).
5. Vercel → import repo, root directory `client`, set `VITE_API_URL` to the
   Render URL → deploy.
6. Put the Vercel URL into Render `CLIENT_ORIGIN` and R2 CORS origins.
7. Verify with DEPLOY.md step 6, then switch the PC off. 🍿
