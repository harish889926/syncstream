# SyncStream — Private Watch Party Platform

## v2: completely online (no PC, no tunnel) 🎉

v2 makes SyncStream run fully in free cloud tiers: **Vercel** (frontend) +
**Render** (backend) + **Cloudflare R2** (movies — browser uploads directly
to R2 and streams directly from it, zero egress fees) + **Turso** (database).
Upload the movie once with your fast connection, then switch your PC off —
no `cloudflared`, nothing running at home.

👉 **Go-live guide: [DEPLOY.md](DEPLOY.md)** · What changed: [CHANGELOG-V2.md](CHANGELOG-V2.md)

New in v2: direct-to-cloud uploads with progress/speed/ETA/cancel and
format warnings, emoji reactions, buffering sync (everyone pauses while
someone buffers, resumes together), "Start together" 3-2-1 countdown,
invite link + QR code, storage meter with auto-expiry, PWA install,
cinema-dark UI polish. Local mode (no cloud env vars) behaves exactly as
v1 — disk uploads, local-videos scan, SQLite file.

Honest limits: Render's free backend sleeps after ~15 min idle (first visit
~1 min to wake; a playing movie keeps streaming from R2 regardless), R2's
free tier holds 10 GB (auto-delete after 72h by default keeps you inside
it), and browsers still only reliably play MP4 (H.264 + AAC) / WebM — the
app warns before you upload MKV/AVI/MOV files that may not play.

---


A working private video-watching platform: real auth, real rooms, real synchronized
playback, real chat. Built and tested end-to-end (register → login → create room →
join → upload video → range-request streaming → socket sync) before being handed to you.

## What's real vs. what's stubbed

The original brief asked for a lot — some of it needs infrastructure/accounts I can't
provision on your behalf, or is a large separate build (WebRTC voice/video). Here's the
honest breakdown:

**Fully working:**
- Registration, login, bcrypt password hashing, JWT auth, dev-mode forgot/reset password
- Dashboard: your rooms, public rooms, create/join room (with optional room password)
- Rooms: room ID, invite link, public/private, password protection, host role
- Host controls: lock room, kick, ban, transfer host
- Video upload (MP4/MKV/AVI/MOV/WEBM) with file picker, playlist, delete (upload/delete/scan stay host-only — anyone can pick which already-added video plays)
- Synchronized playback: play/pause/seek/speed/video-change is shared by **every member in the room**, not just the host — anyone's action broadcasts to everyone in real time, with late-joiners (or anyone leaving and rejoining) catching up to the live timestamp automatically
- Range-request video streaming (real seeking/scrubbing, not full-file downloads)
- Player: play/pause, volume, mute, fullscreen, picture-in-picture, 0.5x–2x speed, ±10s skip, progress bar, remaining/total time, theater mode, keyboard shortcuts (space/←/→/m/f/t). In fullscreen, chat becomes a minimal floating overlay in the corner — no background box, just text with a subtle shadow for readability, messages fade out on their own after a few seconds, and there's a tiny toggle to hide it entirely. Doesn't cover the movie.
- Subtitles (`.srt` / `.vtt`): name them like the video (`Movie.eng.srt`), drop them in `server/local-videos` and Scan folder (or use **💬 Add subtitle**). A **💬 CC** button appears in the player with Off + each language; each person chooses their own. SRT is converted to WebVTT on the fly, since browsers only load VTT.
- Playback diagnostics: the player shows **Buffering…** and plain-language errors (unsupported codec, dropped connection) instead of a silent black box; **📶 Test connection** measures your real download speed from the host and compares it to the video's bitrate; **💾 Play my own copy** plays the same movie from your own disk while only play/pause/position stay synced. See "Video buffers, lags, or won't play".
- Android TV / TV browsers: a passwordless **📺 Connect a TV** flow (no signing in with a remote) and controls that work without a mouse. See "Android TV" below.
- Audio language switching for dubbed movies — name files `Movie.eng.mp4` / `Movie.hin.mp4` etc. and they group into one playlist entry with a 🌐 language switcher, letting each person pick their own language independently (purely local, works identically in every browser since it's just picking a different file). See "Audio language switching" below.
- Live chat: messages, timestamps, typing indicator, auto-scroll, join/leave/lock/pause/resume/video-change notices, quick emoji
- Voice & video call (WebRTC, opt-in): join with camera/mic, toggle camera and mic independently, see everyone else's video tiles with a "camera off"/muted indicator when they've toggled theirs off. Peer-to-peer media, signaled through the same socket connection — the server never touches the audio/video itself. Optional free Cloudflare TURN relay for when direct connections fail (see below).
- Playlist changes (upload, local-folder scan, delete) broadcast live to everyone in the room — so if your friend adds a video, it shows up in your playlist immediately too, and picking it to play actually works for both of you.
- A **🔄 Sync now** button pulls the current video + playback position + full playlist fresh from the server, and a **📂 Playlist / upload** button jumps straight to the playlist panel.
- **Automatic reconnection recovery**: if your connection drops (WiFi reset, laptop sleep, a brief tunnel blip) and comes back, the app detects it, shows a connection status banner, and automatically rejoins the room, resyncs playback position, refreshes the playlist and chat history, and reconnects the voice/video call — no manual refresh needed, no "orphaned" session where you and your friend silently drift apart.
- Rate limiting, Helmet security headers, CORS locked to your frontend origin, input validation, parameterized SQL (no injection surface)
- Dark glassmorphism UI, purple/blue accents, responsive down to mobile

**Stubbed or deferred (needs accounts, hardware, or a much bigger build):**
- Email verification / real password-reset emails — no email provider is wired up; forgot-password currently returns the reset token directly in the API response instead of emailing it. Swap in Resend/SendGrid later.
- Profile pictures — schema supports it, no upload UI wired up yet.
- Screen share, push-to-talk — the voice/video call is always-on mic/camera with mute toggles, not push-to-talk; screen share wasn't added, though it reuses the same WebRTC plumbing so it's a smaller follow-up than the original call feature was.
- "Request playback control" for members — moot now; every member can already drive playback directly.
- Cloudinary image storage, MongoDB Atlas — this build uses local SQLite + local disk storage instead, so you can run it immediately with zero external accounts. Swapping to MongoDB/Cloudinary later is a data-layer change, not a rewrite — the routes stay the same shape.
- Subtitles, Chromecast, Discord presence, mobile app, admin dashboard — all future-features from your list, not attempted.

## Voice & video call — how it works, and what to do if it only shows your own camera

The call uses WebRTC: once both people click "Join call," their browsers exchange a
connection offer/answer through the existing Socket.IO connection (the server just
relays that handshake, it never sees or touches the actual audio/video), then camera
and mic data flows **directly between the two devices** — not through your server or
tunnel — once they've found a path to each other.

**If you only ever see/hear your own camera and mic, never the other person's,** that's
the textbook sign of no direct path being found between your two networks (common with
home routers, mobile networks, or anything with stricter NAT). Free public STUN (used by
default, no setup needed) works for a lot of connections but not all of them. The panel
shows "Couldn't connect" on a peer's tile when this happens, instead of failing silently.

### Fixing it: free Cloudflare TURN relay (you already have a Cloudflare account)

1. Go to the Cloudflare dashboard → **Realtime** → **TURN** and create a TURN key. You'll
   get a **Token ID** and an **API Token** — keep both.
2. In `server/.env`, set:
   ```
   CF_TURN_KEY_ID=your-token-id
   CF_TURN_API_TOKEN=your-api-token
   ```
3. Restart the server (`npm start`). That's it — the app automatically fetches
   short-lived TURN credentials per user and uses them as a fallback whenever a direct
   connection can't be found.

Cloudflare's free tier covers 1,000 GB/month of TURN relay traffic — enormous overkill
for two people occasionally video-calling; you will not hit that limit doing this
casually. Without this configured, the call still tries (via STUN only) and often
succeeds, but isn't guaranteed to for every network combination.

## If sync isn't working between you and a remote friend

If playback/chat sync worked fine on the same WiFi but breaks down over long distance —
especially if it looks like **each of you can only see your own uploads/videos** — you
are almost certainly not actually in the same session. This isn't a code bug; check:

1. **Only one of you should be running the server.** Whoever's laptop is running
   `npm start` (or the single-server build) + the Cloudflare tunnel is "hosting." The
   other person does **not** run their own copy — they just open the tunnel URL in a
   browser.
2. **Both of you must open the exact same tunnel URL.** If your friend has an old
   trycloudflare link bookmarked from a previous session, it's dead — tunnel URLs change
   every restart. Always send a fresh link.
3. **Both of you must be in the same room**, not each independently clicking "Create
   room." One of you creates it, copies the invite link (or shares the Room ID), and the
   other explicitly joins that room.
4. **Confirm it with the Members panel.** Once you're both truly in the same room, the
   "online" count in the Members panel should show 2. If it shows 1 on each of your
   screens, you're each alone in your own session — go back to steps 1-3.

## Recovering from a dropped connection (WiFi reset, laptop sleep, long movies)

Any network blip — your WiFi resetting, a laptop going to sleep, a brief hiccup in the
tunnel — used to leave you stuck: connected to the server but silently out of sync,
with your friend's chat/video drifting away from yours until someone reloaded the page.

This is now handled automatically:
- A banner appears (🟠 Reconnecting… / 🔴 Disconnected) so you always know your
  connection state instead of it failing silently.
- The moment the connection comes back, the app automatically rejoins the room, pulls
  the current video + exact playback position, refreshes the chat history (so you don't
  lose messages sent while you were offline) and the playlist, and reconnects the
  voice/video call if you were in one.
- You should land back in sync within a second or two of reconnecting — no manual
  refresh needed. If it ever looks off anyway, the **🔄 Sync now** button forces the
  same resync on demand.

The server is also more tolerant of brief drops now (it waits up to 60 seconds of
silence before considering a connection dead, instead of ~20), so short blips during a
2-hour movie shouldn't disconnect you at all in the first place.

## Running it locally

You need Node.js 18+ installed.

**Backend:**
```bash
cd server
cp .env.example .env      # edit JWT_SECRET to something long/random
npm install
npm start                 # runs on http://localhost:4000
```

**Frontend** (separate terminal):
```bash
cd client
npm install
npm run dev                # runs on http://localhost:5173
```

Open `http://localhost:5173`, register, create a room, and open the invite link in
another browser (or incognito window) to test sync with a second "user."

The SQLite database file (`server/syncstream.db`) and uploaded videos
(`server/uploads/`) persist between restarts — delete them to reset.

## Running it just from your own laptop (no hosting accounts, no cost)

If you're fine with the video library disappearing when you restart your laptop, this
is the simplest possible setup — one process on your machine, exposed to the internet
through a free tunnel, for exactly as long as your laptop is on.

**1. Build the frontend into the backend (one-time per code change):**
```bash
./build-single-server.sh
```
This builds the React app and copies it into `server/public`. The backend now serves
both the API and the website from a single port (4000) — no separate frontend server,
no CORS to worry about.

**2. Start the server:**
```bash
cd server
cp .env.example .env    # first time only — edit JWT_SECRET to something random
npm install
npm start
```
Visit `http://localhost:4000` — the whole site works locally now.

**3. Expose it to the internet with a free tunnel.** Pick one:

- **Cloudflare Tunnel (recommended — no account needed for a quick tunnel):**
  ```bash
  # macOS: brew install cloudflared | Windows: winget install --id Cloudflare.cloudflared
  cloudflared tunnel --url http://localhost:4000
  ```
  It prints an `https://something.trycloudflare.com` URL. Send that URL to your friend.

- **ngrok (needs a free account + authtoken):**
  ```bash
  ngrok http 4000
  ```
  Prints an `https://something.ngrok-free.app` URL to share.

Either way: both of you open that URL, register, create a room, share the invite link,
and watch together. Real-time sync, chat, and everything else works exactly as tested —
the tunnel is just carrying the same HTTP/WebSocket traffic that worked on localhost.

**Things to know about this setup:**
- The tunnel URL usually changes every time you restart `cloudflared`/`ngrok` (free
  tier), so you'll re-share a new link each session — not a big deal for a "hey, want to
  watch something" plan.
- Your laptop has to stay on and awake (disable sleep) for the whole watch party, since
  it's now the server.
- Uploaded videos live in `server/uploads/` on your disk — delete that folder any time
  to reclaim space, no cloud cleanup needed.
- If you make code changes, re-run `./build-single-server.sh` and restart `npm start`.

## Big movie files: skip the upload, use the local library

Browser uploads are slow and prone to failing on multi-GB files (the default upload
cap is 8GB, but a flaky connection or a slow disk can still make a 3-4GB upload time
out long before it gets there). Since you're running this on your own laptop, there's
no reason to upload files that are already sitting on your disk.

1. Copy movie files straight into `server/local-videos/` in File Explorer/Finder —
   MP4, MKV, AVI, MOV, or WEBM.
2. In the room (as host), click **📁 Scan folder** in the playlist panel.
3. They show up instantly, tagged `local`, ready to play — no upload, no size limit,
   no waiting.

Re-scanning is safe — already-registered files are skipped, so you can just keep adding
new movies to the folder and hit Scan folder again each time. Deleting a `local` video
from a room's playlist only removes it from that room's list; the actual file in
`local-videos/` is never touched, so it's safe to reuse the same file across rooms.

## Audio language switching

**This works by grouping separate files, not by switching tracks inside one file** — an
earlier version tried using the browser's native multi-audio-track API
(`HTMLMediaElement.audioTracks`), but that turned out to be unreliable for MKV files in
practice (it depends on exactly which codecs Chrome's playback pipeline decides to parse
for a given container, which is inconsistent). This approach works the same way in every
browser, because it isn't relying on any special API at all — it's just picking a
different file.

**How to set it up**: if you have the same movie in multiple languages as separate
files, name them with a language code before the extension:
```
Interstellar.eng.mp4
Interstellar.hin.mp4
Interstellar.spa.mp4
```
Drop them all into `server/local-videos` and hit **Scan folder** (or upload them with
those names via the upload button). The playlist shows them as **one entry** — "🌐 3
languages" — instead of three separate rows. Recognized codes: `eng`/`en`, `spa`/`es`,
`fre`/`fra`/`fr`, `ger`/`deu`/`de`, `ita`/`it`, `por`/`pt`, `jpn`/`ja`, `kor`/`ko`,
`chi`/`zho`/`zh`, `hin`/`hi`, `tel`/`te`, `tam`/`ta`, `rus`/`ru`, `ara`/`ar`.

**Switching languages** is a 🌐 button in the player, and it's entirely personal — each
person in the room can pick their own language independently, since it just changes
which file *you* stream. Your playback position and play/pause state carry over exactly
when you switch, because the app already re-syncs position on every video load — that
machinery just gets reused here.

**If you only have one file with multiple tracks *muxed inside it*** (a typical MKV
movie rip with English + dubbed audio baked into one file), you need to split it into
separate files first — `ffmpeg` can do this without re-encoding the video, so it's fast
even for a 2-hour movie:
```bash
# See which audio tracks exist and their language tags
ffprobe -v error -show_entries stream=index,codec_type:stream_tags=language input.mkv

# Extract track 0 (English) and track 1 (Hindi) into separate files.
# -c:a aac converts audio to a browser-playable codec — needed if the
# source tracks are AC3/DTS, which no browser can decode at all, grouped
# or not.
ffmpeg -i input.mkv -map 0:v -map 0:a:0 -c:v copy -c:a aac Interstellar.eng.mp4
ffmpeg -i input.mkv -map 0:v -map 0:a:1 -c:v copy -c:a aac Interstellar.hin.mp4
```
Video is copied (not re-encoded) in both commands, so this is quick — the only real work
is re-encoding the audio track, which is small and fast even for a long movie.

## Subtitles

**Adding them.** Put the subtitle file next to the movie in `server/local-videos` and click
**Scan folder**, or use **💬 Add subtitle** to upload one. Formats: `.srt` and `.vtt`.

**Matching them to the movie.** Subtitles are paired with a movie by filename, ignoring
case and punctuation, so all of these work for `Interstellar.mp4`:
`Interstellar.srt`, `Interstellar.eng.srt`, `interstellar.en.srt`. If the movie has several
audio languages (`Interstellar.eng.mp4`, `Interstellar.hin.mp4`) the same subtitles apply to
all of them. A matching subtitle is switched on automatically (English first); choose **Off**
in the 💬 menu to hide it.

If the names don't line up (for example `Movie.2023.1080p.mkv` and `Movie.srt`), the subtitle
is still listed in the 💬 menu under the matching ones, with its filename, so you can pick it
by hand. Rename it to match the video if you want it picked automatically.

**Seeking and sync.** Captions follow the movie's position: drag the bar, skip, or let the
room jump to another time and the right line appears for that moment. The captions are drawn
by the app, above the controls (the browser's own captions were hidden behind them while
paused), and get larger in fullscreen/TV mode.

**If the subtitles are early or late**, open the 💬 menu and use **Timing**: −0.5s / +0.5s
(positive = later). It's per viewer and resets when the movie changes.

**Encodings.** Subtitle files are often not UTF-8. UTF-8 (with or without BOM), UTF-16 and
Windows-1252 (Western European accents) are detected automatically. Other legacy encodings
(Arabic, Cyrillic, Indic code pages) may show wrong characters; re-save the file as UTF-8
in any text editor.

**What isn't supported**
- Subtitles stored *inside* an MKV aren't visible to browsers. Extract them first:
  `ffmpeg -i movie.mkv -map 0:s:0 Movie.eng.srt`
- `.ass`/`.ssa` styled subtitles, and image-based ones (PGS/VobSub, common on Blu-ray rips).

## Android TV

**What this is — and isn't.** This is the website opened in a TV browser. It is *not* a
native Android TV app and there is no Play Store listing; that would be a separate project.
I also haven't been able to test on a physical Android TV — the pairing API flow is
tested end to end, and the page uses standard keyboard/focus behavior that TV remotes
generate, but real-device quirks are possible.

**Getting a browser.** Many Android/Google TV devices don't include one. Availability
varies by device; look in your TV's app store for a TV-friendly browser, or sideload one.

**Connecting with no login on the TV:**
1. On the TV browser, open `https://YOUR-SITE/tv`. It shows a 6-character code.
2. On your phone or laptop (signed in, inside the room), click **📺 Connect a TV** and type the code.
3. The TV opens that room automatically. It joins as a guest member (e.g. "CozyTVK9BK")
   with the same permissions as anyone else — it can play/pause/seek and chat.

Notes:
- Codes last 10 minutes and work once. The TV can request a new one any time.
- **You still have to type the site address once on the TV.** A quick Cloudflare tunnel
  gives a long random URL that changes every run, which is miserable with a remote. A named
  tunnel (free Cloudflare account) gives one stable address you can bookmark on the TV.
- Controls now appear on any key press/touch (not just mouse hover) and stay visible
  while paused; a bright focus outline shows which button the remote has selected.
- TV browsers vary in codec support (HEVC, AC3/DTS audio); if a file plays on your laptop
  but is silent or black on the TV, re-encode to H.264 + AAC (see the audio section).
- Guest accounts are marked `is_guest` in the database but aren't cleaned up automatically yet.

## Video buffers, lags, or won't play

**What I measured (500 MB test file, server on the same machine):** the app's streaming
path moved data at roughly 1 Gbps or more and handled seeks and aborted requests cleanly, so
the server code itself isn't what makes video slow. One real bug *was* found and fixed:
video requests were counted against the general 300-requests-per-minute API limit, and a
player that is seeking or re-buffering over a slow link sent enough range requests to get
`429 Too Many Requests` (143 of 400 in the test), which stalls playback. Streaming now has
its own, much higher limit. Range handling was also tightened (suffix ranges, proper
416 responses, a read error can no longer crash the server).

**What actually limits big videos is usually the path from the host to the viewer:**

1. **The host's upload speed.** The viewer can only receive as fast as the host can send.
   A 3 GB, 2-hour movie averages about 3.4 Mbps; a high-quality rip can be 20-80 Mbps.
   Rule of thumb: the viewer's measured speed from the host should be at least 1.5x the
   video's bitrate. Many home connections upload far slower than they download.
2. **The tunnel.** Cloudflare's docs say quick tunnels (`cloudflared tunnel --url ...`) are
   for testing and development only: no uptime guarantee and a cap of 200 concurrent
   requests (HTTP 429 beyond it). Whether pushing lots of video through Cloudflare's
   network is allowed is also a grey area; staff answers are inconsistent and some users
   report warnings after heavy streaming. For regular movie nights, avoid depending on it.
3. **The file itself.** Browsers can't decode HEVC/H.265 video or AC3/DTS audio (typical
   in MKV rips), and MP4s with metadata at the end of the file start slowly because the
   browser must fetch the end first.

I can't see your network from here, so the app now helps you find out which one it is:

- **📶 Test connection** (in the room) downloads a few MB from the host and tells you the
  speed, compared against the current video's average bitrate.
- The player shows **Buffering…** when it's waiting on data, and an explicit message if the
  file's format or codec can't be played at all.

**The best fix for big files: 💾 Play my own copy.** If your friend has the same movie file
(you send it once, by whatever means you like), they click **💾 Play my own copy** in the
room and pick it. Their player then reads from their own disk, so nothing is streamed from
you and there's no tunnel bandwidth involved; the room still keeps play/pause/seeking in
sync. It must be the exact same file, or positions won't line up. It switches off
automatically when the room changes movie, and there's a button to return to streaming.

**If you do stream, make the file easier to stream** (needs `ffmpeg`):
```bash
# See what's inside (video/audio codecs and bitrates)
ffprobe -v error -show_entries stream=codec_type,codec_name,bit_rate -of default=nw=1 movie.mkv

# Video already H.264? Just remux: no quality loss, takes seconds. AAC audio,
# and metadata moved to the front so playback starts immediately.
ffmpeg -i movie.mkv -map 0:v:0 -map 0:a:0 -c:v copy -c:a aac -movflags +faststart movie.mp4

# HEVC, or too big for your upload? Re-encode to roughly 3 Mbps (slower to run).
ffmpeg -i movie.mkv -map 0:v:0 -map 0:a:0 -c:v libx264 -preset veryfast -crf 24 \
  -maxrate 3M -bufsize 6M -c:a aac -b:a 128k -movflags +faststart movie.mp4
```
Also: joining the voice/video call while streaming uses upload bandwidth too. On a slow
connection, leave the call or turn cameras off while the movie plays.

## Deploying for free on real hosting — SUPERSEDED by DEPLOY.md (v2)

> The v1 notes below are kept for history. Use **DEPLOY.md** Path A instead: it solves the ephemeral-disk problem with R2 + Turso.

### Old v1 notes

- **Frontend → Vercel**: point it at the `client` folder, build command `npm run build`,
  output `dist`. Set an environment-aware API base URL (currently the Vite dev proxy
  handles `/api` and `/socket.io` locally — for production, either serve both from the
  same domain via Render's static hosting, or update `src/lib/api.ts`/`src/lib/socket.ts`
  to point at your Render backend URL).
- **Backend → Render**: point it at the `server` folder, build `npm install`, start
  `npm start`. Set `JWT_SECRET`, `CLIENT_ORIGIN` (your Vercel URL), `PORT` env vars.
  ⚠️ Render's free tier has an **ephemeral filesystem** — uploaded videos and the SQLite
  file will be wiped on redeploy/restart. For anything beyond a demo, either upgrade to
  a paid Render disk, or swap video storage for an object store (Backblaze B2/S3-compatible,
  has a free tier) and swap SQLite for MongoDB Atlas free tier (schema is simple enough
  to port in an afternoon).
- **Database**: SQLite works fine for a friend-group scale app and needs no separate
  hosting. If you want MongoDB Atlas specifically (as in your original brief), the
  `server/src/db.js` file is the only place that would need rewriting — the route files
  wouldn't change much.

## Known limitations worth knowing about

- Playback sync no longer does jarring hard-seeks for small drift — since this was
  actually causing visible "jump forward + stutter" during normal use (see next
  section), it now ignores drift under 0.75s and gently nudges playback speed to catch
  up on drift up to 2.5s, only hard-seeking for bigger gaps.
- Large video uploads (multi-GB 4K files) will be slow on Render's free tier bandwidth —
  this is an infra limit, not a code one.
- ~~`multer@1.x` has known CVEs~~ — fixed in v2 (multer 2.x).

## "The video keeps jumping forward" / "it's laggy"

Two different things can cause this, and they need different fixes:

**Sync jumping/stutter (fixed):** dragging the progress bar used to send a network seek
on every tiny drag movement, which then echoed back and hard-snapped the video's
position repeatedly — that's what looked like the video "automatically moving forward."
Fixed by only sending the seek once you release the progress bar (dragging itself stays
purely local and smooth), and by replacing hard position-snapping with a gentle
speed-based catch-up for small drift, only hard-seeking for gaps bigger than 2.5s.

**Genuine lag/stutter during playback (a bandwidth limit, not a bug):** if you're
running the server on your own laptop and streaming a large local video to a
long-distance friend, the video has to travel over *your home internet's upload
bandwidth* — which on most home connections is far lower than your download speed.
A friend far away watching a movie you're hosting will only ever play as smoothly as
your upload speed allows. Symptoms: stuttering, buffering, or the video visibly falling
behind for the other person specifically (not for you). This is a hardware/ISP limit the
app can't work around — if it's consistently bad, either the file's bitrate is too high
for your upload speed, or real hosting (see the free-hosting section above) with proper
server bandwidth is the fix, not a code change.

## Troubleshooting

**`npm install` fails on `better-sqlite3` / asks for Visual Studio / node-gyp errors:**
This shouldn't happen anymore — the server uses Node's built-in `node:sqlite` module
instead of `better-sqlite3`, specifically to avoid native compilation. If you still hit
this, you likely have a stale `node_modules`/`package-lock.json` from an older version
of this project; delete both in `server/` and run `npm install` again.

**Requires Node.js 22.13+ (or 23.4+).** `node:sqlite` isn't available before that. Check
your version with `node --version`; if you're on something older, install a current LTS
from nodejs.org. You'll see an `ExperimentalWarning: SQLite is an experimental feature`
line on startup — that's expected and harmless, not an error.
