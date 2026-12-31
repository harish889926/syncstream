import path from "path";

// Common ISO 639 codes people actually use in filenames, mapped to a
// readable label. Deliberately a whitelist — matching only known codes
// avoids false positives on ordinary dotted filenames like "Movie.2023.mp4"
// or "Movie.1080p.mp4".
export const LANGUAGE_LABELS = {
  en: "English", eng: "English",
  es: "Spanish", spa: "Spanish",
  fr: "French", fre: "French", fra: "French",
  de: "German", ger: "German", deu: "German",
  it: "Italian", ita: "Italian",
  pt: "Portuguese", por: "Portuguese",
  ja: "Japanese", jpn: "Japanese",
  ko: "Korean", kor: "Korean",
  zh: "Chinese", chi: "Chinese", zho: "Chinese",
  hi: "Hindi", hin: "Hindi",
  te: "Telugu", tel: "Telugu",
  ta: "Tamil", tam: "Tamil",
  ru: "Russian", rus: "Russian",
  ar: "Arabic", ara: "Arabic",
};

/**
 * Given a filename like "Movie Night.eng.mp4", detects a trailing language
 * code before the extension and returns a grouping key (everything before
 * the code) plus the language. Returns null when no known code is found —
 * the caller should treat that file as its own singleton group.
 */
export function detectLanguageVariant(filename) {
  const ext = path.extname(filename);
  const base = filename.slice(0, filename.length - ext.length);
  const lastDot = base.lastIndexOf(".");
  if (lastDot === -1) return null;

  const code = base.slice(lastDot + 1).toLowerCase();
  const label = LANGUAGE_LABELS[code];
  if (!label) return null;

  return { groupKey: base.slice(0, lastDot), language: code, languageLabel: label };
}
