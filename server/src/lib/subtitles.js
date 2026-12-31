/**
 * Subtitle helpers: decode whatever encoding the file is in, convert SRT to
 * WebVTT (the only format browsers load via <track>), and shift timing.
 */

// Subtitle files are very often NOT UTF-8 (Windows-1252 for Western
// languages, UTF-16 from some editors). Reading them as UTF-8 turns accented
// characters into garbage and can break cue parsing entirely.
export function decodeSubtitleBuffer(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString("utf16le");
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const body = Buffer.from(buf.subarray(2, 2 + ((buf.length - 2) & ~1)));
    return body.swap16().toString("utf16le");
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(buf);
  }
}

/** SRT -> WebVTT: "WEBVTT" header, and "00:00:01,000" -> "00:00:01.000". */
export function srtToVtt(srtContent) {
  const lines = srtContent.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const fixed = lines.map((line) =>
    // Only touch timing lines, never dialogue that happens to contain a time.
    line.includes("-->")
      ? line.replace(/(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})/g, (_, h, m, s, ms) =>
          `${h.padStart(2, "0")}:${m}:${s}.${ms.padEnd(3, "0")}`)
      : line
  );
  return `WEBVTT\n\n${fixed.join("\n").trim()}\n`;
}

const TS = /(?:(\d{1,2}):)?(\d{2}):(\d{2})\.(\d{3})/g;

/** Moves every cue by `offsetSeconds` (positive = subtitles appear later). */
export function shiftVtt(vtt, offsetSeconds) {
  const delta = Math.round(offsetSeconds * 1000);
  if (!delta) return vtt;
  return vtt
    .split("\n")
    .map((line) => {
      if (!line.includes("-->")) return line;
      return line.replace(TS, (_, h, m, s, ms) => {
        let t = Number(h || 0) * 3600000 + Number(m) * 60000 + Number(s) * 1000 + Number(ms) + delta;
        if (t < 0) t = 0;
        const H = Math.floor(t / 3600000);
        const M = Math.floor((t % 3600000) / 60000);
        const S = Math.floor((t % 60000) / 1000);
        const MS = t % 1000;
        return `${String(H).padStart(2, "0")}:${String(M).padStart(2, "0")}:${String(S).padStart(2, "0")}.${String(MS).padStart(3, "0")}`;
      });
    })
    .join("\n");
}
