import { Router } from "express";
import { requireAuth } from "../middleware/auth.js";

const router = Router();

// If you've set up a free Cloudflare Realtime TURN key (see README — "Voice
// & video call keeps failing between us"), this mints short-lived credentials
// for the requesting user and hands them to the client. Without it, the
// client just falls back to STUN-only, which works for most home networks
// but can fail to connect two specific people behind stricter NATs.
router.get("/turn-credentials", requireAuth, async (req, res) => {
  const keyId = process.env.CF_TURN_KEY_ID;
  const apiToken = process.env.CF_TURN_API_TOKEN;

  if (!keyId || !apiToken) {
    return res.json({ iceServers: null });
  }

  try {
    const response = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${keyId}/credentials/generate-ice-servers`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl: 86400 }), // 24 hours
      }
    );

    if (!response.ok) {
      console.error("Cloudflare TURN credential request failed:", response.status, await response.text());
      return res.json({ iceServers: null });
    }

    const data = await response.json();
    // Cloudflare returns { iceServers: { urls, username, credential } } —
    // normalize to an array either way, since RTCPeerConnection expects one.
    const iceServers = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
    res.json({ iceServers });
  } catch (err) {
    console.error("Error fetching Cloudflare TURN credentials:", err.message);
    res.json({ iceServers: null });
  }
});

export default router;
