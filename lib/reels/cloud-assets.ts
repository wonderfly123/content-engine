/**
 * The library videos a cut's shots may name: assets of the cut's OWN brand (and its workspace), videos, not archived,
 * with the original on our R2 bucket under that workspace. An asset of another brand or workspace, or one that is
 * archived, deleted or not a video, is simply absent from the answer, so every caller treats it exactly like an id
 * that does not exist.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { originalKeyOf, type AssetScope, type WebCopyStatus } from "@/lib/assets/web-copy";
import { clipsProblem, type Clip } from "./clips";
import { toClip } from "./cloud-clips";
import type { CloudClip } from "./stores/types";

const { assets, brands } = schema;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ClipAsset {
  id: string;
  /** The asset's title in the library. */
  label: string;
  /** Length in whole seconds as the library stores it, or null when it does not know it yet. */
  seconds: number | null;
  /**
   * How far a shot may reach into the video: the stored length + 1 s, because `duration_sec` is a whole number (an
   * 8.4 s clip is stored as 8). The render pads a shot whose source ends early and fails only when `in` is past the end.
   * Null when the length is unknown.
   */
  maxSeconds: number | null;
  /** The original's R2 key (server only). */
  originalKey: string;
  /** The stored thumbnail (r2://... or a link), or null. */
  thumbnailUrl: string | null;
  webCopy: WebCopyStatus;
}

export async function clipAssets(scope: AssetScope, ids: readonly string[]): Promise<Map<string, ClipAsset>> {
  const valid = [...new Set(ids.filter((id) => typeof id === "string" && UUID.test(id)).map((id) => id.toLowerCase()))];
  const out = new Map<string, ClipAsset>();
  if (valid.length === 0) return out;
  const rows = await db
    .select({ id: assets.id, kind: assets.kind, label: assets.label, durationSec: assets.durationSec, archived: assets.archived, storageUrl: assets.storageUrl, thumbnailUrl: assets.thumbnailUrl, webCopyStatus: assets.webCopyStatus, webCopyKey: assets.webCopyKey })
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .where(and(inArray(assets.id, valid), eq(assets.brandId, scope.brandId), eq(brands.workspaceId, scope.workspaceId)));
  for (const r of rows) {
    const originalKey = originalKeyOf(r.storageUrl, scope.workspaceId);
    if (r.kind !== "video" || r.archived || !originalKey) continue;
    out.set(r.id, {
      id: r.id,
      label: r.label.trim() || "Clip",
      seconds: r.durationSec && r.durationSec > 0 ? r.durationSec : null,
      maxSeconds: r.durationSec && r.durationSec > 0 ? r.durationSec + LENGTH_ROUNDING : null,
      originalKey,
      thumbnailUrl: r.thumbnailUrl,
      webCopy: r.webCopyStatus === "ready" && r.webCopyKey ? "ready" : (r.webCopyStatus as WebCopyStatus),
    });
  }
  return out;
}

/** `duration_sec` is whole seconds: a video can be up to this much longer than stored. */
export const LENGTH_ROUNDING = 1;

/** A length the checks accept when the library does not know a video's length: the render decides. */
const UNKNOWN_LENGTH = Number.MAX_SAFE_INTEGER;

/**
 * Why these shots cannot be used, or null. `found` holds the usable assets (clipAssets); `allowed`, when given, is
 * the set the shots must stay within (the assets the cut already uses).
 */
export function cloudClipsProblem(list: readonly CloudClip[], found: Map<string, ClipAsset>, allowed?: ReadonlySet<string>): string | null {
  const clips: Clip[] = list.map(toClip);
  const missing = clips.findIndex((c) => !found.has(c.file.toLowerCase()) || (allowed && !allowed.has(c.file.toLowerCase())));
  if (missing >= 0) return `Clip ${missing + 1} is not a video in this brand's library.`;
  const problem = clipsProblem(clips, (file) => found.get(file.toLowerCase())?.maxSeconds ?? UNKNOWN_LENGTH);
  if (!problem) return null;
  const at = clips.findIndex((c) => problem.startsWith(c.file));
  // clipsProblem names the file; here that is an id, so say which clip instead.
  return at >= 0 ? `Clip ${at + 1}${problem.slice(clips[at].file.length)}.` : `${problem[0].toUpperCase()}${problem.slice(1)}.`;
}
