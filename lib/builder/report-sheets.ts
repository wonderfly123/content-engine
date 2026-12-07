/**
 * The contact sheets a cloud preview render brings back (RenderJob.report): what frames to cut from the finished video
 * and what each tile shows, so a builder can look at the whole cut without a local ffmpeg. Pure.
 *
 *   shot sheets    one per 5 shots, one row per shot, 5 tiles per row at 10, 30, 50, 70 and 90 % of that shot's window
 *                  in the cut (columns 5)
 *   moments sheet  the opening (1.0, 2.5 and 4.0 s), the cover frame when given, and the middle of each caption line
 *
 * A sheet holds at most 30 frames and a job at most 20 sheets, so a cut of more than 95 shots gets no report.
 */
const FPS = 30;
export const SHOTS_PER_SHEET = 5;
export const SHOT_FRACTIONS = [0.1, 0.3, 0.5, 0.7, 0.9] as const;
export const MAX_SHEET_FRAMES = 30;
export const MAX_SHEETS = 20;
export const MAX_REPORT_SHOTS = (MAX_SHEETS - 1) * SHOTS_PER_SHEET;
export const MOMENT_TIMES = [1, 2.5, 4] as const;

export interface PlannedShot {
  speed: number;
  dur: number;
}

export interface SheetTile {
  /** Seconds into the cut. */
  at: number;
  label: string;
}

export interface PlannedSheet {
  /** 1-based, the sheet-NN.jpg it is stored as. */
  index: number;
  times: number[];
  columns: number;
  kind: "shots" | "moments";
  tiles: SheetTile[];
  /** One plain sentence on how to read the sheet. */
  description: string;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const clock = (n: number) => `${Number(n.toFixed(2))}s`;

/** Where each shot sits in the cut, as the render lays it out (round(dur / speed * 30) frames, at least 1). */
export function shotWindows(shots: readonly PlannedShot[]): Array<{ from: number; to: number }> {
  let frames = 0;
  return shots.map((s) => {
    const from = frames / FPS;
    frames += Math.max(1, Math.round((s.dur / s.speed) * FPS));
    return { from, to: frames / FPS };
  });
}

export const cutSeconds = (shots: readonly PlannedShot[]): number => {
  const w = shotWindows(shots);
  return w.length ? w[w.length - 1].to : 0;
};

/** Evenly thinned to at most `n` items, keeping the first and last. */
function thin<T>(items: readonly T[], n: number): T[] {
  if (items.length <= n) return [...items];
  if (n <= 1) return items.slice(0, n);
  return Array.from({ length: n }, (_, i) => items[Math.round((i * (items.length - 1)) / (n - 1))]);
}

export interface ReportPlan {
  sheets: PlannedSheet[];
}

/**
 * The sheets for a cut of `shots`. `captions` are the lines as they show in the cut (seconds of the cut) and `coverAt` the
 * suggested cover frame. Null when the cut has too many shots for a report.
 */
export function planReport(shots: readonly PlannedShot[], captions: ReadonlyArray<{ from: number; to: number; text: string }> = [], coverAt?: number): ReportPlan | null {
  if (shots.length === 0 || shots.length > MAX_REPORT_SHOTS) return null;
  const windows = shotWindows(shots);
  const total = windows[windows.length - 1].to;
  // A frame at exactly the end is past the last one: stay half a frame inside.
  const inside = (t: number) => r3(Math.min(Math.max(t, 0), total - 1 / (2 * FPS)));
  const sheets: PlannedSheet[] = [];
  for (let first = 0; first < windows.length; first += SHOTS_PER_SHEET) {
    const group = windows.slice(first, first + SHOTS_PER_SHEET);
    const tiles: SheetTile[] = group.flatMap((w, row) =>
      SHOT_FRACTIONS.map((f) => ({ at: inside(w.from + f * (w.to - w.from)), label: `shot ${first + row + 1} at ${Math.round(f * 100)}%` })),
    );
    const last = first + group.length;
    sheets.push({
      index: sheets.length + 1,
      kind: "shots",
      columns: SHOT_FRACTIONS.length,
      times: tiles.map((t) => t.at),
      tiles,
      description:
        `Shots ${first + 1} to ${last}: one row per shot, left to right at 10, 30, 50, 70 and 90 % of the shot ` +
        group.map((w, i) => `(row ${i + 1} = shot ${first + i + 1}, ${clock(w.from)} to ${clock(w.to)})`).join(", ") + ".",
    });
  }

  const moments: SheetTile[] = MOMENT_TIMES.filter((t) => t < total).map((t) => ({ at: inside(t), label: `${clock(t)} into the cut` }));
  if (coverAt !== undefined && coverAt < total) moments.push({ at: inside(coverAt), label: `cover frame (cover_at ${clock(coverAt)})` });
  const room = MAX_SHEET_FRAMES - moments.length;
  const lines = thin(captions.filter((c) => c.to > c.from), Math.max(0, room));
  for (const line of lines) {
    const text = line.text.length > 40 ? `${line.text.slice(0, 39)}…` : line.text;
    moments.push({ at: inside((line.from + line.to) / 2), label: `middle of caption "${text}" (${clock(line.from)} to ${clock(line.to)})` });
  }
  if (moments.length) {
    sheets.push({
      index: sheets.length + 1,
      kind: "moments",
      columns: 5,
      times: moments.map((m) => m.at),
      tiles: moments,
      description: `Moments, left to right then top to bottom: ${moments.map((m, i) => `${i + 1} = ${m.label} at ${clock(m.at)}`).join("; ")}.`,
    });
  }
  return { sheets };
}
