import { Router } from "express";
import crypto from "crypto";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

// Sends N MB of incompressible data so a viewer's browser can measure the
// real download speed from the host to them (through the tunnel and the
// host's upload link). That path is almost always what limits big videos.
router.get("/", requireAuth, (req, res) => {
  const mb = Math.min(Math.max(parseInt(req.query.mb, 10) || 8, 1), 32);
  const total = mb * 1024 * 1024;
  res.writeHead(200, {
    "Content-Type": "application/octet-stream",
    "Content-Length": total,
    "Cache-Control": "no-store",
  });

  let sent = 0;
  let closed = false;
  res.on("close", () => (closed = true));

  function pump() {
    while (!closed && sent < total) {
      const n = Math.min(256 * 1024, total - sent);
      sent += n;
      if (!res.write(crypto.randomBytes(n))) {
        res.once("drain", pump);
        return;
      }
    }
    if (!closed) res.end();
  }
  pump();
});

export default router;
