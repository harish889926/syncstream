# Deploying SyncStream v2

Three ways to run it. **Path A is the one you asked for**: completely online,
no PC running, no `cloudflared`, ₹0 — you upload the movie once with your fast
connection, then switch your PC off.

| | A. Free cloud (recommended) | B. Oracle Always Free VM | C. Local |
|---|---|---|---|
| Frontend | Vercel (free) | Same container | Vite dev / single server |
| Backend | Render free web service | Docker on the VM | Your PC |
| Movies | Backblaze B2 (10 GB free, no card) or Cloudflare R2 | VM disk (200 GB total) | Your disk |
| Database | Turso free (libSQL/SQLite) | Volume on VM | SQLite file |
| PC must stay on? | **No** | No | Yes |
| Cost | ₹0 within free tiers | ₹0 (card verification) | ₹0 |

Why this split? The backend is tiny (rooms, sync, chat) but movie files are
huge. Render's free disk is ephemeral and it sleeps after 15 minutes idle, so
nothing important may live there. Instead: the browser uploads the movie
**directly to R2** and streams **directly from R2** — movie bytes never pass
through Render. Accounts/rooms/playlist live on Turso, which persists.

---

## Path A — Free, zero-PC (Vercel + Render + R2 + Turso)

You need free accounts: **Cloudflare**, **Turso**, **Render**, **Vercel**, and
this code in a **GitHub repo** (Render/Vercel deploy from Git). Do the steps
in this order — later steps need values from earlier ones.

### 1. Movie storage: Backblaze B2 (no card) or Cloudflare R2

**Backblaze B2 — chosen for this deployment (no payment method):**
1. [backblaze.com](https://www.backblaze.com) → sign up → **B2 Cloud
   Storage → Buckets → Create a Bucket**: name it something globally unique
   (e.g. `syncstream-<yourname>`), **Private**. Note the **Endpoint** shown
   for the bucket, e.g. `s3.us-west-004.backblazeb2.com` — the middle part
   (`us-west-004`) is the region.
2. Bucket → **Lifecycle Settings**: choose **Keep only the last version**
   (otherwise B2 keeps deleted movie versions and they still count toward
   the 10 GB free tier, defeating the 72-hour auto-delete).
3. Bucket → **CORS Rules**: share with your Vercel origin (step 5; use all
   origins until then, tighten after) and apply to the **S3 Compatible API**
   (or Both). The rule must allow `s3_put`, `s3_get`, `s3_head`, allow all
   headers, and **expose `ETag`** — without ETag, multipart uploads fail at
   the very end. Exact rule:
   ```json
   [{"corsRuleName":"syncstream-uploads","allowedOrigins":["https://YOUR-APP.vercel.app"],
     "allowedOperations":["s3_get","s3_put","s3_head"],"allowedHeaders":["*"],
     "exposeHeaders":["ETag","Content-Length","Content-Range","Accept-Ranges"],
     "maxAgeSeconds":3600}]
   ```
4. **Application Keys → Add a New Application Key**: scope it to this bucket
   only, Read and Write. Copy the **keyID** and **applicationKey** (shown
   once). The master key does **not** work with the S3 API — it must be a
   bucket application key.
5. Render env (step 4): `R2_ENDPOINT=https://s3.<region>.backblazeb2.com`,
   `R2_REGION=<region>`, `R2_FORCE_PATH_STYLE=1`,
   `R2_ACCESS_KEY_ID=<keyID>`, `R2_SECRET_ACCESS_KEY=<applicationKey>`,
   `R2_BUCKET=<bucket>`. (Variable names keep the R2_ prefix for both
   providers; the storage layer is plain S3.)
6. Free-tier honesty: 10 GB stored free; streaming out is free up to
   **3x your average stored size per month**, then $0.01/GB. Keeping
   ~7 GB of movies stored gives ~21 GB free streaming/month — plenty for
   a few friends. Auto-delete after 72h keeps storage inside 10 GB.

**Cloudflare R2 alternative** (faster from India, unlimited free streaming,
but activation requires a card/PayPal on file even for the free tier):


1. Cloudflare dashboard → **R2 Object Storage** → **Create bucket**,
   name it `syncstream`. (R2 asks you to enable it on the account first;
   the free tier is 10 GB storage/month, 1M write + 10M read operations,
   and **egress is always free** — that's why streaming from R2 costs ₹0.)
2. Note your **Account ID** (shown on the R2 overview page).
3. **Manage R2 API Tokens → Create API token**: permission
   **Object Read & Write**, scoped to the `syncstream` bucket. Copy the
   **Access Key ID** and **Secret Access Key** (shown once).
4. Bucket → **Settings → CORS Policy → Edit**, paste this (replace the
   origin with your Vercel URL from step 5; you can add it now as a
   placeholder and edit after — uploads will fail until it's correct):

   ```json
   [
     {
       "AllowedOrigins": ["https://YOUR-APP.vercel.app", "http://localhost:5173"],
       "AllowedMethods": ["GET", "PUT", "HEAD"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["ETag", "Content-Length", "Content-Range", "Accept-Ranges"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   `ExposeHeaders: ["ETag"]` is **critical** — without it the browser can't
   read each uploaded part's ETag and multipart uploads can't complete.
   The app detects this and tells you, but save yourself the debugging.

### 2. Turso database

1. [turso.tech](https://turso.tech) → sign up (GitHub login works) →
   **Create Database**, name `syncstream`, pick a region near you
   (e.g. Mumbai `bom` if offered).
2. Copy the **database URL** (`libsql://syncstream-....turso.io`).
3. **Create token** for the database and copy it. (Free tier is far beyond
   what this app needs — it stores accounts, rooms, chat and playlist rows,
   never movie bytes.)

### 3. Push this code to GitHub

Create a repo (private is fine) and push this whole folder. **Never commit
real secrets** — `.env` is gitignored; keys go into Render/Vercel dashboards.

### 4. Render backend

1. Render dashboard → **New → Blueprint**, connect the repo. It reads
   `render.yaml` and creates the free `syncstream-api` web service
   (Singapore region, health check `/api/health`, `JWT_SECRET` auto-generated).
2. When prompted (or later under **Environment**), fill in:

   | Variable | Value |
   |---|---|
   | `CLIENT_ORIGIN` | `https://YOUR-APP.vercel.app` (from step 5 — set after, then redeploy; comma-separate multiple) |
   | `R2_ACCOUNT_ID` | from step 1 |
   | `R2_ACCESS_KEY_ID` | from step 1 |
   | `R2_SECRET_ACCESS_KEY` | from step 1 |
   | `R2_BUCKET` | `syncstream` |
   | `TURSO_DATABASE_URL` | from step 2 |
   | `TURSO_AUTH_TOKEN` | from step 2 |
   | `VIDEO_RETENTION_HOURS` | `72` (cloud movies auto-delete after 3 days; `0` = keep forever) |
   | `CF_TURN_KEY_ID` / `CF_TURN_API_TOKEN` | optional, voice/video NAT fallback (see README) |

3. Deploy and note the backend URL, e.g. `https://syncstream-api.onrender.com`.
4. Open `https://syncstream-api.onrender.com/api/health` — you should see
   `{"ok":true,"db":"turso","storage":"r2"}`. If it says `local`, an env var
   is missing/misspelled.

### 5. Vercel frontend

1. Vercel → **Add New → Project**, import the repo, set **Root Directory**
   to `client`. Framework preset: Vite (`client/vercel.json` handles the
   SPA rewrites). 
2. Environment variable: `VITE_API_URL` = your Render URL
   (`https://syncstream-api.onrender.com`, no trailing slash).
3. Deploy. Note the frontend URL, e.g. `https://syncstream.vercel.app`.
4. **Close the loop**: put that URL into Render's `CLIENT_ORIGIN`
   (step 4) and into the R2 CORS `AllowedOrigins` (step 1), then redeploy
   Render (Manual Deploy → Deploy latest commit, or just saving env vars
   triggers a restart).

### 6. Verify end-to-end

1. Open the Vercel URL, register, create a room.
2. Playlist panel should show a **☁️ Cloud** badge and the storage meter.
3. Drag in a small MP4: progress shows MB/s + ETA, upload goes straight to
   R2, the row shows a **☁️ Cloud** badge and an expiry.
4. Open the invite link (or scan the QR) in a private window / phone,
   register a second user, join, press play — sync, chat, reactions,
   buffering pause and countdown should all work.
5. Switch your PC off. It keeps working. That's the point. 🎉

### Honest free-tier limits

- **Render sleeps** after ~15 minutes without traffic. The first visit after
  that takes **~1 minute** to wake (the page loads from Vercel instantly,
  then login/rooms wait for the backend). Once awake it's normal. If the
  backend sleeps *during* a movie, **the movie keeps playing** (it streams
  from R2, not Render) — only chat/sync pause until someone's client
  reconnects and wakes it.
- **R2 free tier is 10 GB stored.** At 1.4 GB/movie that's ~7 movies.
  `VIDEO_RETENTION_HOURS=72` auto-deletes cloud movies/subtitles after
  3 days so you stay inside it; the playlist storage meter shows usage.
  Beyond 10 GB it's ~$0.015–0.0185/GB-month (100 GB ≈ $1.35–1.67/month),
  egress still free.
- **Upload format matters.** Browsers play MP4 (H.264 + AAC) and WebM
  reliably. MKV/AVI/MOV files often contain HEVC video or AC3/DTS audio
  that browsers can't decode — the app warns before uploading those.
  Convert once on your PC:
  `ffmpeg -i movie.mkv -map 0:v:0 -map 0:a:0 -c:v libx264 -crf 20 -c:a aac -movflags +faststart movie.mp4`
- **Playback links are presigned** (default 6 hours, auto-refreshed by the
  player) and only issued to room members. If you set
  `R2_PUBLIC_BASE_URL` to a public bucket domain instead, links become
  permanent and anyone who gets one can watch — simpler, less private.
- Voice/video calls are peer-to-peer; without the optional Cloudflare TURN
  keys some network pairs won't connect (see README).

---

## Path B — Oracle Cloud Always Free (Docker, everything on one VM)

Best if you want a big permanent library (~150 GB usable of the 200 GB disk)
and no sleep. Downsides: card verification at signup, ARM capacity in India
regions is often "out of capacity", and you maintain the VM.

1. Create an Always Free ARM instance (Ubuntu), open ports 80/443 (and 4000
   only if testing without a proxy) in the security list + VM firewall.
2. Install Docker, clone this repo, then:

   ```bash
   JWT_SECRET=$(openssl rand -hex 32) CLIENT_ORIGIN=https://your-domain.example \
     docker compose up -d --build
   ```

   Data (DB, uploads, local-videos) persists in the `syncstream-data`
   volume. Drop movie files into the volume's `local-videos/` and use
   **Scan folder**, or upload through the browser.
3. Put HTTPS in front (required for camera/mic + PWA install): Caddy is the
   easiest — `caddy reverse-proxy --from your-domain.example --to localhost:4000`
   with a domain pointing at the VM. Set `CLIENT_ORIGIN` to that origin.
4. Optionally still set the R2/Turso env vars — the same image supports
   cloud storage/database if you prefer.

## Path C — Local (unchanged)

```bash
cd server && cp .env.example .env   # set JWT_SECRET
npm install && npm start            # http://localhost:4000
cd ../client && npm install && npm run dev   # http://localhost:5173
```

Or single-server: `./build-single-server.sh`, then `npm start` in `server/`
serves everything on port 4000. No R2/Turso vars = local disk + SQLite,
local-videos scan, exactly as v1 behaved.
