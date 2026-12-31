// In local dev this stays empty and Vite's proxy (vite.config.ts) forwards
// /api to localhost:4000. In production, set VITE_API_URL to your deployed
// backend's full URL (e.g. https://syncstream-api.onrender.com) as an
// environment variable in Vercel — the frontend and backend live on
// different domains once deployed, so relative paths stop working.
export const API_ROOT = import.meta.env.VITE_API_URL || "";
const BASE = `${API_ROOT}/api`;

function getToken() {
  return localStorage.getItem("syncstream_token");
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      ...(options.body && !(options.body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as any).error || "Something went wrong. Please try again.");
  }
  return data as T;
}

export const api = {
  register: (body: { username: string; email: string; password: string }) =>
    request<{ token: string; user: any }>("/auth/register", { method: "POST", body: JSON.stringify(body) }),
  login: (body: { identifier: string; password: string }) =>
    request<{ token: string; user: any }>("/auth/login", { method: "POST", body: JSON.stringify(body) }),
  me: () => request<{ user: any }>("/auth/me"),
  forgotPassword: (email: string) =>
    request<{ message: string; resetToken?: string }>("/auth/forgot-password", {
      method: "POST",
      body: JSON.stringify({ email }),
    }),
  resetPassword: (resetToken: string, newPassword: string) =>
    request<{ message: string }>("/auth/reset-password", {
      method: "POST",
      body: JSON.stringify({ resetToken, newPassword }),
    }),

  listRooms: () => request<{ myRooms: any[]; publicRooms: any[] }>("/rooms"),
  createRoom: (body: { name: string; isPublic: boolean; password?: string }) =>
    request<{ room: any }>("/rooms", { method: "POST", body: JSON.stringify(body) }),
  joinRoom: (id: string, password?: string) =>
    request<{ room: any }>(`/rooms/${id}/join`, { method: "POST", body: JSON.stringify({ password }) }),
  getRoom: (id: string) => request<any>(`/rooms/${id}`),

  uploadVideo: (roomId: string, file: File) => {
    const form = new FormData();
    form.append("video", file);
    return request<{ video: any }>(`/videos/${roomId}/upload`, { method: "POST", body: form });
  },
  deleteVideo: (roomId: string, videoId: string) =>
    request<{ message: string }>(`/videos/${roomId}/${videoId}`, { method: "DELETE" }),
  scanLocalVideos: (roomId: string) =>
    request<{ added: any[]; addedSubtitles: any[]; message: string }>(`/videos/${roomId}/scan`, { method: "POST" }),

  turnCredentials: () => request<{ iceServers: RTCIceServer[] | null }>("/turn-credentials"),

  uploadSubtitle: (roomId: string, file: File) => {
    const form = new FormData();
    form.append("subtitle", file);
    return request<{ subtitle: any }>(`/videos/${roomId}/subtitles/upload`, { method: "POST", body: form });
  },
  deleteSubtitle: (roomId: string, subtitleId: string) =>
    request<{ message: string }>(`/videos/${roomId}/subtitles/${subtitleId}`, { method: "DELETE" }),
  // offset: seconds to shift the subtitles (positive = later). Part of the
  // URL so changing it makes the browser fetch a freshly shifted file.
  subtitleVttUrl: (roomId: string, subtitleId: string, offset = 0) =>
    `${BASE}/videos/${roomId}/subtitles/${subtitleId}/vtt?token=${encodeURIComponent(getToken() || "")}${
      offset ? `&offset=${offset}` : ""
    }`,

  videoStreamUrl: (roomId: string, videoId: string) =>
    `${BASE}/videos/${roomId}/${videoId}/stream?token=${encodeURIComponent(getToken() || "")}`,

  // Cloud mode: returns a short-lived presigned R2 URL (movie streams
  // straight from Cloudflare, backend not in the path). Local mode: the
  // range-stream URL. `relative` means prefix with API_ROOT.
  playbackUrl: (roomId: string, videoId: string) =>
    request<{ url: string; expiresAt: number | null; storage: "r2" | "local"; relative?: boolean }>(
      `/videos/${roomId}/${videoId}/playback-url`
    ),

  storageInfo: (roomId: string) =>
    request<{
      mode: "r2" | "local";
      usedBytes: number;
      fileCount: number;
      roomBytes: number;
      roomFileCount: number;
      quotaBytes: number;
      retentionHours: number;
      maxUploadBytes: number;
    }>(`/videos/${roomId}/storage`),

  // Direct-to-R2 multipart upload session (see lib/upload.ts).
  uploadInit: (roomId: string, body: { filename: string; contentType: string; sizeBytes: number }) =>
    request<{ mode: "r2" | "local"; sessionId?: string; partSize?: number; partCount?: number }>(
      `/videos/${roomId}/upload/init`,
      { method: "POST", body: JSON.stringify(body) }
    ),
  uploadPartUrls: (roomId: string, sessionId: string, partNumbers: number[]) =>
    request<{ parts: { partNumber: number; url: string }[] }>(
      `/videos/${roomId}/upload/${sessionId}/parts`,
      { method: "POST", body: JSON.stringify({ partNumbers }) }
    ),
  uploadComplete: (roomId: string, sessionId: string, parts: { partNumber: number; etag: string }[]) =>
    request<{ video: any }>(`/videos/${roomId}/upload/${sessionId}/complete`, {
      method: "POST",
      body: JSON.stringify({ parts }),
    }),
  uploadAbort: (roomId: string, sessionId: string) =>
    request<{ message: string }>(`/videos/${roomId}/upload/${sessionId}/abort`, { method: "POST" }),

  // Passwordless TV pairing (pages/Tv.tsx + ConnectTvModal). No auth on
  // start/status: the TV has no account yet — that's the point.
  tvStart: () => request<{ code: string; expiresInSeconds: number }>("/tv/start", { method: "POST" }),
  tvStatus: (code: string) =>
    request<{ status: "waiting" | "active" | "expired"; token?: string; roomId?: string }>(`/tv/status/${code}`),
  tvActivate: (code: string, roomId: string) =>
    request<{ message: string }>("/tv/activate", { method: "POST", body: JSON.stringify({ code, roomId }) }),

  // Downloads a few MB from the host and times it, so we can tell a slow
  // connection apart from an app problem when video buffers.
  speedTest: async (mb = 8) => {
    const t0 = performance.now();
    const res = await fetch(`${BASE}/speedtest?mb=${mb}`, {
      headers: { Authorization: `Bearer ${getToken() || ""}` },
      cache: "no-store",
    });
    if (!res.ok) throw new Error("Speed test failed");
    const buf = await res.arrayBuffer();
    const seconds = (performance.now() - t0) / 1000;
    return { mbps: (buf.byteLength * 8) / seconds / 1e6, bytes: buf.byteLength, seconds };
  },
};

export function setToken(token: string) {
  localStorage.setItem("syncstream_token", token);
}
export function clearToken() {
  localStorage.removeItem("syncstream_token");
}
export { getToken };
