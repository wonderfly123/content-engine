/**
 * The quality report of a render job (`report` in the job): black and frozen stretches, loudness and true peak of the
 * finished file, and frame sheets (contact sheets of frames at chosen times) the builder looks at. Pure: the
 * validation, the ffmpeg argument lists, the parsing of ffmpeg's log, and the cleaned result. container/report.ts runs it.
 * No Cloudflare or Node imports.
 */
import { finite, isRecord, validUrl, type ValidateOptions } from "./links.ts";

export const MAX_SHEETS = 20;
export const MAX_SHEET_TIMES = 30;
export const MAX_SHEET_COLUMNS = 10;
/** Each frame in a sheet is scaled to this size (a 9:16 thumbnail). */
export const SHEET_FRAME_WIDTH = 216;
export const SHEET_FRAME_HEIGHT = 384;
const SHEET_QUALITY = 4;
/** One frame, so a time is never placed on the cut's last frame boundary. */
const FRAME_SECONDS = 1 / 30;

export interface ReportSheet {
  /** https presigned PUT (image/jpeg). */
  url: string;
  /** Seconds in the cut, 1 to 30 of them; the sheet shows one frame for each, in this order. */
  times: number[];
  /** Frames per row, 1 to 10. */
  columns: number;
}

export interface RenderReport {
  sheets: ReportSheet[];
}

export interface Span {
  from: number;
  to: number;
}

/** What the report found in the finished file. */
export interface ReportResult {
  black: Span[];
  freeze: Span[];
  /** Integrated loudness in LUFS, or null when it could not be measured. */
  lufs: number | null;
  /** True peak in dBFS, or null. */
  truePeak: number | null;
  /** Sheets uploaded. */
  sheets: number;
}

/** The report of a job, or the plain sentence that says what is wrong with it. `maxTime` is the longest a cut may be. */
export function validReport(v: unknown, opts: ValidateOptions, maxTime: number): { report: RenderReport } | { error: string } {
  if (!isRecord(v)) return { error: '"report" must be an object with "sheets".' };
  if (!Array.isArray(v.sheets) || v.sheets.length < 1 || v.sheets.length > MAX_SHEETS) return { error: `"report.sheets" must hold 1 to ${MAX_SHEETS} sheets.` };
  const sheets: ReportSheet[] = [];
  for (let i = 0; i < v.sheets.length; i++) {
    const s: unknown = v.sheets[i];
    const at = `Report sheet ${i + 1}`;
    if (!isRecord(s)) return { error: `${at} must be an object with "url", "times" and "columns".` };
    const url = validUrl(s.url, opts);
    if (!url) return { error: `${at} needs an https "url".` };
    if (!Array.isArray(s.times) || s.times.length < 1 || s.times.length > MAX_SHEET_TIMES || !s.times.every((t) => finite(t) && t >= 0 && t <= maxTime)) {
      return { error: `${at} needs "times" as 1 to ${MAX_SHEET_TIMES} seconds from 0 to ${Math.round(maxTime * 100) / 100}.` };
    }
    if (!Number.isInteger(s.columns) || (s.columns as number) < 1 || (s.columns as number) > MAX_SHEET_COLUMNS) return { error: `${at} needs "columns" as a whole number from 1 to ${MAX_SHEET_COLUMNS}.` };
    sheets.push({ url, times: s.times as number[], columns: s.columns as number });
  }
  return { report: { sheets } };
}

// ---- ffmpeg ------------------------------------------------------------------------------------------------------

/**
 * One pass over the finished file: blackdetect (d=0.1, pix_th=0.10), freezedetect (n=-60dB, d=0.5) and ebur128 with
 * true peak. The findings are in ffmpeg's log (stderr); framelog=verbose keeps ebur128 to its closing summary at the info log level (the image's ffmpeg 5.1 has no framelog=quiet).
 */
export const detectArgs = (file: string): string[] => [
  "-hide_banner", "-nostats", "-v", "info", "-i", file,
  "-vf", "blackdetect=d=0.1:pix_th=0.10,freezedetect=n=-60dB:d=0.5", "-af", "ebur128=peak=true:framelog=verbose", "-f", "null", "-",
];

/** A time inside the cut: not before 0, and at most one frame before its end. */
export const clampTime = (t: number, cutSeconds: number): number => Math.max(0, Math.min(t, Math.max(0, cutSeconds - FRAME_SECONDS)));

/**
 * One sheet as a single JPEG: one frame per time (each input seeks to its time), scaled to 216x384 and tiled `columns`
 * wide in the order given; a last row that is not full stays black.
 */
export function sheetArgs(file: string, sheet: Pick<ReportSheet, "times" | "columns">, cutSeconds: number, out: string): string[] {
  const n = sheet.times.length;
  const columns = Math.min(sheet.columns, n);
  const rows = Math.ceil(n / columns);
  const inputs = sheet.times.flatMap((t) => ["-ss", clampTime(t, cutSeconds).toFixed(3), "-i", file]);
  const scaled = sheet.times.map((_, i) => `[${i}:v]trim=end_frame=1,setpts=PTS-STARTPTS,scale=${SHEET_FRAME_WIDTH}:${SHEET_FRAME_HEIGHT},setsar=1,format=yuvj420p[f${i}]`);
  const joined = `${sheet.times.map((_, i) => `[f${i}]`).join("")}concat=n=${n}:v=1:a=0,tile=${columns}x${rows}:padding=0:margin=0[sheet]`;
  return [
    "-v", "error", "-y", ...inputs, "-filter_complex", [...scaled, joined].join(";"),
    "-map", "[sheet]", "-frames:v", "1", "-q:v", String(SHEET_QUALITY), "-f", "image2", "-update", "1", out,
  ];
}

// ---- reading ffmpeg's log ----------------------------------------------------------------------------------------

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** The last `label: value unit` of ebur128's summary, as a number; null for "-inf" or when it is not there. */
function lastNumber(log: string, pattern: RegExp): number | null {
  const all = [...log.matchAll(pattern)];
  const m = all[all.length - 1];
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) ? round1(n) : null;
}

/** Black and frozen stretches, loudness and true peak out of the log of `detectArgs`. A stretch still open at the end runs to `cutSeconds`. */
export function parseDetect(log: string, cutSeconds: number): Omit<ReportResult, "sheets"> {
  const black = [...log.matchAll(/black_start:\s*(-?[\d.]+)\s+black_end:\s*(-?[\d.]+)/g)].map((m) => ({ from: round3(Number(m[1])), to: round3(Number(m[2])) }));
  const freeze: Span[] = [];
  let open: number | null = null;
  for (const m of log.matchAll(/freeze_(start|end):\s*(-?[\d.]+)/g)) {
    const t = Number(m[2]);
    if (m[1] === "start") open = t;
    else if (open !== null) {
      freeze.push({ from: round3(open), to: round3(t) });
      open = null;
    }
  }
  if (open !== null) freeze.push({ from: round3(open), to: round3(cutSeconds) });
  return {
    black: black.filter((s) => Number.isFinite(s.from) && Number.isFinite(s.to)),
    freeze,
    lufs: lastNumber(log, /\bI:\s+(-?[\d.]+|-inf)\s+LUFS/g),
    truePeak: lastNumber(log, /\bPeak:\s+(-?[\d.]+|-inf)\s+dBFS/g),
  };
}

const cleanSpans = (v: unknown): Span[] =>
  Array.isArray(v) ? v.filter((s): s is Span => isRecord(s) && finite(s.from) && finite(s.to)).slice(0, 500).map((s) => ({ from: s.from, to: s.to })) : [];

/** A report with only its known fields, or null when `v` is not one. */
export function cleanReport(v: unknown): ReportResult | null {
  if (!isRecord(v)) return null;
  return {
    black: cleanSpans(v.black), freeze: cleanSpans(v.freeze),
    lufs: finite(v.lufs) ? v.lufs : null, truePeak: finite(v.truePeak) ? v.truePeak : null,
    sheets: Number.isInteger(v.sheets) && (v.sheets as number) >= 0 ? (v.sheets as number) : 0,
  };
}
