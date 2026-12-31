// Decides which subtitle files belong to which video, by filename.
//
// A video's own group_key can't be relied on for this: a plain "Movie.mp4"
// (no language code in its name) gets a random group id, while its subtitle
// "Movie.srt" is grouped under "Movie" — so they never matched. Instead,
// compare names directly, ignoring case and punctuation so
// "The.Movie.(2020).mkv" and "the movie 2020.srt" are treated as the same.
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const stripExt = (name: string) => name.replace(/\.[^.]+$/, "");

type VideoLike = { group_key?: string; original_name: string };
type SubtitleLike = { group_key: string };

export function subtitleMatchesVideo(sub: SubtitleLike, video: VideoLike): boolean {
  const key = norm(sub.group_key);
  if (!key) return false;
  return key === norm(video.group_key || "") || key === norm(stripExt(video.original_name));
}
