/**
 * The shot cache of builder renders (workers/render README "Shot cache"): each shot of a render_preview is kept graded and
 * clean (no opening text, no captions) at `builder/<workspaceId>/<brandId>/shots/<hash>.mp4`, so a render after a small
 * change grades only the shots that changed. The hash covers everything that changes a segment's pixels or frames: the
 * source object, in, dur, speed and crop_x, the grade (LUT: its key and the content tag of the .cube) or none, the output size and frame rate, and the cache version.
 * The render service gets a presigned GET and PUT of each key and never a credential.
 *
 * SHOT_CACHE_VERSION is a copy of the worker's CACHE_VERSION (workers/render/src/shot-cache.ts; the worker folder is its own
 * package, so the app does not import from it). workers/render/test/shot-cache.test.ts fails if they differ. Both are
 * bumped together whenever the worker's shot settings change; a worker with another number renders without the cache.
 */
import { createHash } from "node:crypto";
import { buildBuilderShotKey } from "@/lib/storage/keys";

export const SHOT_CACHE_VERSION = 1;
/** The shot the render service makes: 1080x1920 at 30 fps (workers/render/src/plan.ts WIDTH, HEIGHT, FPS). */
export const SHOT_OUTPUT = { width: 1080, height: 1920, fps: 30 } as const;

export interface ShotIdentity {
  /** The storage key of the shot's original. */
  sourceKey: string;
  in: number;
  dur: number;
  speed: number;
  cropX: number | null;
  /** The storage key of its LUT, or null for none. */
  lutKey: string | null;
  /**
   * The LUT object's content tag (its R2 ETag, from a HEAD at render time), so a .cube re-uploaded under the same name
   * makes new keys instead of reusing shots graded with the old one. Only read when lutKey is set.
   */
  lutTag?: string | null;
}

/** The hex sha256 of everything that makes the shot's clean segment, in a fixed order. */
export function shotHash(shot: ShotIdentity): string {
  const parts = [
    `v${SHOT_CACHE_VERSION}`, shot.sourceKey, String(shot.in), String(shot.dur), String(shot.speed), shot.cropX === null ? "centre" : String(shot.cropX),
    shot.lutKey === null ? "no-lut" : `${shot.lutKey}#${shot.lutTag ?? ""}`, `${SHOT_OUTPUT.width}x${SHOT_OUTPUT.height}@${SHOT_OUTPUT.fps}`,
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** The cache key of a shot in this brand's builder area. */
export const shotCacheKey = (scope: { workspaceId: string; brandId: string }, shot: ShotIdentity): string =>
  buildBuilderShotKey({ workspaceId: scope.workspaceId, brandId: scope.brandId, hash: shotHash(shot) });
