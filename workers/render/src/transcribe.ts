/**
 * `kind: "transcribe"`: the words in a stretch of a clip. The container cuts the audio into a small mono mp3 and
 * measures its volume (the ffmpeg lists here); the runner hands the mp3 to Workers AI (whisper) in the same step that
 * sees it, and the job concludes with only the transcript. Pure: validation, ffmpeg arguments, parsing of ffmpeg's
 * log, and the mapping of whisper's answer. No Cloudflare or Node imports.
 */
import { finite, isRecord, validUrl, type ValidateOptions } from "./links.ts";
import { NET_ARGS } from "./plan.ts";

/** The longest stretch transcribed, in seconds (the audio is capped here whatever the job asks). */
export const TRANSCRIBE_MAX_SECONDS = 900;
export const TRANSCRIBE_MIN_SECONDS = 0.3;
export const TRANSCRIBE_MODEL = "@cf/openai/whisper-large-v3-turbo";
export const DEFAULT_LANGUAGE = "en";
/** Seconds into a source; no source in a library is longer than a day. */
const MAX_IN_SECONDS = 86_400;

export interface TranscribeSource {
  url: string;
  /** Seconds into the clip where the audio starts. */
  in: number;
  /** Seconds of audio; absent means to the end, capped at TRANSCRIBE_MAX_SECONDS. */
  dur?: number;
}

export interface TranscriptWord {
  word: string;
  from: number;
  to: number;
}

export interface TranscriptSegment {
  from: number;
  to: number;
  text: string;
  words: TranscriptWord[];
}

/** The source and language of a transcribe job, or the plain sentence that says what is wrong. */
export function validTranscribe(raw: Record<string, unknown>, opts: ValidateOptions): { source: TranscribeSource; language: string } | { error: string } {
  const src = raw.source;
  const url = isRecord(src) ? validUrl(src.url, opts) : null;
  if (!isRecord(src) || !url) return { error: '"source.url" must be an https link.' };
  const start = src.in === undefined ? 0 : src.in;
  if (!finite(start) || start < 0 || start > MAX_IN_SECONDS) return { error: `"source.in" must be seconds from 0 to ${MAX_IN_SECONDS}.` };
  const source: TranscribeSource = { url, in: start };
  if (src.dur !== undefined) {
    if (!finite(src.dur) || src.dur < TRANSCRIBE_MIN_SECONDS || src.dur > TRANSCRIBE_MAX_SECONDS) return { error: `"source.dur" must be from ${TRANSCRIBE_MIN_SECONDS} to ${TRANSCRIBE_MAX_SECONDS} seconds.` };
    source.dur = src.dur;
  }
  const language = raw.language === undefined ? DEFAULT_LANGUAGE : raw.language;
  if (typeof language !== "string" || !/^[a-z]{2}$/.test(language)) return { error: '"language" must be a 2-letter code like "en".' };
  return { source, language };
}

// ---- ffmpeg ------------------------------------------------------------------------------------------------------

/** Seconds of audio the job reads: its `dur`, or to the end, never more than TRANSCRIBE_MAX_SECONDS. */
export const audioSeconds = (source: Pick<TranscribeSource, "dur">): number => Math.min(source.dur ?? TRANSCRIBE_MAX_SECONDS, TRANSCRIBE_MAX_SECONDS);

/** The audio of the range as a mono 16 kHz mp3 at 32 kbit/s, read from the link with input seeking. */
export const extractArgs = (source: TranscribeSource, out: string): string[] => [
  "-v", "error", "-y", ...NET_ARGS, "-ss", source.in.toFixed(3), "-t", audioSeconds(source).toFixed(3), "-i", source.url,
  "-vn", "-map", "0:a:0", "-ac", "1", "-ar", "16000", "-b:a", "32k", "-map_metadata", "-1", out,
];

/** volumedetect's mean and max volume land in ffmpeg's log (stderr). */
export const volumeArgs = (file: string): string[] => ["-hide_banner", "-nostats", "-v", "info", "-i", file, "-af", "volumedetect", "-vn", "-f", "null", "-"];

export const durationArgs = (file: string): string[] => ["-v", "error", "-show_entries", "format=duration", "-print_format", "json", file];

const db = (log: string, label: string): number | null => {
  const m = new RegExp(`${label}:\\s*(-?[\\d.]+|-inf)\\s*dB`).exec(log);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : null;
};

/** Mean and max volume in dB from volumedetect's log; null for silence ("-inf") or when it did not say. */
export const parseVolume = (log: string): { meanDb: number | null; maxDb: number | null } => ({ meanDb: db(log, "mean_volume"), maxDb: db(log, "max_volume") });

/** Seconds from `durationArgs`' JSON, 0 when unreadable. */
export function parseDuration(json: string): number {
  try {
    const n = Number((JSON.parse(json) as { format?: { duration?: unknown } }).format?.duration);
    return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) / 1000 : 0;
  } catch {
    return 0;
  }
}

// ---- whisper's answer --------------------------------------------------------------------------------------------

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const time = (v: unknown): number | null => (finite(v) && v >= 0 ? round3(v) : null);

function wordsOf(v: unknown): TranscriptWord[] {
  if (!Array.isArray(v)) return [];
  const out: TranscriptWord[] = [];
  for (const w of v) {
    if (!isRecord(w) || typeof w.word !== "string") continue;
    const word = w.word.trim();
    const from = time(w.start);
    const to = time(w.end);
    if (word && from !== null && to !== null) out.push({ word, from, to });
  }
  return out;
}

/**
 * The transcript out of whisper-large-v3-turbo's answer: `segments[].start/end/text/words[].word/start/end` mapped to
 * `{ from, to, text, words: [{ word, from, to }] }`, times in seconds from the start of the audio (so relative to the
 * job's `in`). Segments without text or times are dropped; a missing `words` is an empty list.
 */
export function mapWhisper(output: unknown): { text: string; segments: TranscriptSegment[] } {
  const o = isRecord(output) ? output : {};
  const segments: TranscriptSegment[] = [];
  if (Array.isArray(o.segments)) {
    for (const s of o.segments) {
      if (!isRecord(s)) continue;
      const text = typeof s.text === "string" ? s.text.trim() : "";
      const from = time(s.start);
      const to = time(s.end);
      if (text && from !== null && to !== null) segments.push({ from, to, text, words: wordsOf(s.words) });
    }
  }
  const text = typeof o.text === "string" && o.text.trim() ? o.text.trim() : segments.map((s) => s.text).join(" ");
  return { text, segments };
}

/** Segments with only the known fields (a result that came through a poll or storage); anything malformed is dropped. */
export function cleanTranscriptSegments(v: unknown): TranscriptSegment[] {
  if (!Array.isArray(v)) return [];
  const out: TranscriptSegment[] = [];
  for (const s of v) {
    if (!isRecord(s) || typeof s.text !== "string" || !finite(s.from) || !finite(s.to)) continue;
    const words = (Array.isArray(s.words) ? s.words : []).filter((w): w is TranscriptWord => isRecord(w) && typeof w.word === "string" && finite(w.from) && finite(w.to));
    out.push({ from: s.from, to: s.to, text: s.text, words: words.map((w) => ({ word: w.word, from: w.from, to: w.to })) });
  }
  return out;
}
