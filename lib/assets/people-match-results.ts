/**
 * Between the face matcher (scripts/people-match/match.py) and the database: which moments of a video to sample, the
 * matcher's JSON result checked at the boundary, and one item's result turned into tags and suggestions
 * (lib/assets/people-auto.ts writes them). Pure, so the backfill and a later upload worker share it.
 */
import { z } from "zod";
import type { AutoMatch } from "./people-auto";
import { rangesFromHits, type FrameHit } from "./people-ranges";

/** A lone matched frame (no neighbour) needs at least this similarity to count; OpenCV's own match line is 0.363. */
export const LONE_FRAME_MIN = 0.42;
/** At most this many frames are read from one clip; longer clips are sampled further apart. */
export const MAX_FRAMES_PER_CLIP = 180;

export interface SamplePlan {
  /** Seconds between samples. */
  interval: number;
  times: number[];
}

/**
 * When to read frames from a clip: `fps` a second, spread further apart when that would be more than `maxFrames`.
 * Unknown duration: one frame at the start.
 */
export function sampleTimes(durationSec: number | null | undefined, fps = 1, maxFrames = MAX_FRAMES_PER_CLIP): SamplePlan {
  const rate = Number.isFinite(fps) && fps > 0 ? Math.min(fps, 10) : 1;
  const cap = Math.max(1, Math.floor(maxFrames));
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 0) return { interval: 1 / rate, times: [0] };
  const interval = Math.max(1 / rate, durationSec / cap);
  const times: number[] = [];
  // Never ask for a frame in the last 0.05 s: seeking there often finds nothing.
  for (let k = 0; k < cap && k * interval < durationSec - 0.05; k++) times.push(Math.round(k * interval * 1000) / 1000);
  return { interval, times: times.length ? times : [0] };
}

const hitSchema = z.object({ t: z.number().finite().min(0), s: z.number().finite().min(-1).max(1) });

export const matcherOutputSchema = z.object({
  version: z.literal(1),
  models: z.record(z.string()),
  thresholds: z.object({ match: z.number(), maybe: z.number() }).passthrough(),
  references: z.array(
    z.object({
      personId: z.string(),
      imagesUsed: z.number().int().min(0),
      errors: z.array(z.object({ image: z.string(), error: z.string() })),
      error: z.string().optional(),
    }),
  ),
  items: z.array(
    z.object({
      id: z.string(),
      framesRead: z.number().int().min(0),
      framesFailed: z.number().int().min(0),
      facesSeen: z.number().int().min(0),
      framesWithFaces: z.number().int().min(0),
      people: z.array(
        z.object({
          personId: z.string(),
          best: z.number().finite(),
          matched: z.boolean(),
          frames: z.array(hitSchema),
          maybeFrames: z.array(hitSchema),
        }),
      ),
    }),
  ),
});
export type MatcherOutput = z.infer<typeof matcherOutputSchema>;
export type MatcherItem = MatcherOutput["items"][number];

export interface ItemContext {
  kind: "video" | "image";
  /** Videos: seconds between samples and the clip's length. */
  interval?: number;
  durationSec?: number | null;
  loneMin?: number;
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000;

/**
 * One item's matcher result as tags and suggestions. A photo: tagged when a face matched, suggested when only a "maybe"
 * did. A video: tagged when its matched frames make at least one on-screen range (a lone weak frame does not);
 * otherwise suggested, with the ranges of every close frame so a person can check them.
 */
export function toAutoMatches(item: MatcherItem, ctx: ItemContext): AutoMatch[] {
  const out: AutoMatch[] = [];
  for (const p of item.people) {
    if (p.frames.length === 0 && p.maybeFrames.length === 0) continue;
    const confidence = round3(p.best);
    if (ctx.kind !== "video") {
      out.push({ personId: p.personId, status: p.frames.length > 0 ? "tagged" : "suggested", confidence, ranges: null, secondsOnScreen: null });
      continue;
    }
    const opts = { interval: ctx.interval && ctx.interval > 0 ? ctx.interval : 1, duration: ctx.durationSec ?? null, loneMin: ctx.loneMin ?? LONE_FRAME_MIN };
    const sure = rangesFromHits(p.frames as FrameHit[], opts);
    if (sure.ranges.length > 0) {
      out.push({ personId: p.personId, status: "tagged", confidence, ranges: sure.ranges, secondsOnScreen: sure.seconds });
      continue;
    }
    const close = rangesFromHits([...p.frames, ...p.maybeFrames] as FrameHit[], { ...opts, loneMin: -1 });
    out.push({ personId: p.personId, status: "suggested", confidence, ranges: close.ranges, secondsOnScreen: close.seconds });
  }
  return out;
}
