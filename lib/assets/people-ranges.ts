/**
 * When a person is on screen in a video, from the frames the face matcher (scripts/people-match) found them in. Pure:
 * no database, no server-only imports, so the asset page uses the same formatting the backfill and connector do.
 *
 * Frames are sampled every `interval` seconds; a matched sample at `t` stands for [t, t + interval). Samples close
 * together join into one range, and one missed sample inside a run does not split it. A lone matched sample is kept
 * only when its similarity is at least `loneMin` (one frame is weaker evidence than several).
 */

export interface FrameHit {
  /** Seconds from the start of the clip. */
  t: number;
  /** Cosine similarity to the person's reference photo. */
  s: number;
}

export interface TimeRange {
  start: number;
  end: number;
}

export interface RangeOptions {
  /** Seconds between samples. */
  interval: number;
  /** The clip's length in seconds; ranges never go past it. Null when unknown. */
  duration?: number | null;
  /** The similarity a single-sample range needs to be kept. */
  loneMin: number;
  /** Samples that may be missed inside a run without splitting it (default 1). */
  maxMissed?: number;
}

export interface OnScreen {
  ranges: TimeRange[];
  /** Total seconds inside the ranges. */
  seconds: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Merged on-screen ranges and total seconds from a person's matched frames. */
export function rangesFromHits(hits: readonly FrameHit[], opts: RangeOptions): OnScreen {
  const interval = opts.interval;
  if (!(interval > 0) || !Number.isFinite(interval)) throw new Error("interval must be a positive number of seconds");
  const maxMissed = Math.max(0, Math.floor(opts.maxMissed ?? 1));
  const duration = opts.duration != null && opts.duration > 0 ? opts.duration : null;
  // One hit per time (the best), in time order; anything outside the clip is dropped.
  const byT = new Map<number, number>();
  for (const h of hits) {
    if (!Number.isFinite(h.t) || h.t < 0 || (duration !== null && h.t >= duration)) continue;
    byT.set(h.t, Math.max(byT.get(h.t) ?? -Infinity, h.s));
  }
  const sorted = [...byT.entries()].map(([t, s]) => ({ t, s })).sort((a, b) => a.t - b.t);
  const joinGap = interval * (maxMissed + 1) + interval * 0.25;
  const runs: FrameHit[][] = [];
  for (const h of sorted) {
    const run = runs[runs.length - 1];
    if (run && h.t - run[run.length - 1].t <= joinGap) run.push(h);
    else runs.push([h]);
  }
  const ranges: TimeRange[] = [];
  for (const run of runs) {
    if (run.length === 1 && run[0].s < opts.loneMin) continue;
    const start = run[0].t;
    let end = run[run.length - 1].t + interval;
    if (duration !== null) end = Math.min(end, duration);
    if (end <= start) continue;
    const last = ranges[ranges.length - 1];
    if (last && start <= last.end) last.end = Math.max(last.end, round2(end));
    else ranges.push({ start: round2(start), end: round2(end) });
  }
  return { ranges, seconds: round2(ranges.reduce((n, r) => n + (r.end - r.start), 0)) };
}

/** 4.2 -> "0:04", 75 -> "1:15", 3725 -> "1:02:05". */
export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** "on screen 0:04 to 0:11, 0:20 to 0:31 +2 more", or null when there are no ranges. */
export function describeRanges(ranges: readonly TimeRange[] | null | undefined, shown = 2): string | null {
  if (!ranges || ranges.length === 0) return null;
  const head = ranges.slice(0, Math.max(1, shown)).map((r) => `${formatClock(r.start)} to ${formatClock(Math.max(r.end, r.start))}`);
  const more = ranges.length - head.length;
  return `on screen ${head.join(", ")}${more > 0 ? ` +${more} more` : ""}`;
}

/** Ranges read back from the database (jsonb): only well-formed ones, in order. Anything else is dropped. */
export function parseRanges(value: unknown): TimeRange[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((r): r is TimeRange => Boolean(r) && typeof r === "object" && Number.isFinite((r as TimeRange).start) && Number.isFinite((r as TimeRange).end) && (r as TimeRange).end > (r as TimeRange).start)
    .map((r) => ({ start: r.start, end: r.end }))
    .sort((a, b) => a.start - b.start);
}
