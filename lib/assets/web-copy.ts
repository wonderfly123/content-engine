/**
 * Web copies of library videos, for the Reels clip editor: the browser plays a cut's shots from these small H.264
 * copies (long edge 960, a keyframe every 15 frames) instead of the camera originals. One per video asset, at
 * `ws/<workspace>/webcopy/<asset>.mp4` (lib/storage/keys.ts), made by the render container's `proxy` job
 * (lib/media/render-worker.ts) and confirmed with a HEAD before it counts.
 *
 *   ensureWebCopies(ids, scope) -> for each video of the scope's brand without a copy: claim the row (pending, a new
 *                                  job id), POST the proxy job. Idempotent: a copy that is ready or was asked for less
 *                                  than 30 minutes ago is left alone; an older pending or failed one is asked for again.
 *   applyProxyResult(callback)  -> only for the job the row still names: ready (after the HEAD) or failed.
 *
 * Web copies do not count against the workspace's storage allowance (lib/limits/storage.ts): they are derived and can
 * be made again. Their keys never leave the server; the browser gets a short presigned link per request.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, isNull, lt, ne, or, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { postRenderJob, renderCallbackUrl, renderTarget, RENDER_LINK_SECONDS, RENDER_NOT_SET_UP, type RenderCallback } from "@/lib/media/render-worker";
import { buildWebCopyKey, isWebCopyKey } from "@/lib/storage/keys";
import { headObject, presignGet, presignPut, R2_URI_PREFIX } from "@/lib/storage/r2";

const { assets, brands } = schema;

export const WEB_COPY_STATUSES = ["none", "pending", "ready", "failed"] as const;
export type WebCopyStatus = (typeof WEB_COPY_STATUSES)[number];

/** A request older than this (pending or failed) may be made again. */
export const WEB_COPY_RETRY_MS = 30 * 60 * 1000;

/** The brand (and its workspace) the caller was checked against. */
export interface AssetScope {
  workspaceId: string;
  brandId: string;
}

export interface EnsureResult {
  /** Each asset of the scope's brand that was asked about, with its copy's status after this call. */
  statuses: Map<string, WebCopyStatus>;
  /** Why no copy could be asked for (cloud rendering not set up, or the container unreachable), or null. */
  problem: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The R2 key of an asset's original, when it is stored on our bucket under this workspace; else null. */
export function originalKeyOf(storageUrl: string | null | undefined, workspaceId: string): string | null {
  if (!storageUrl?.startsWith(R2_URI_PREFIX)) return null;
  const key = storageUrl.slice(R2_URI_PREFIX.length);
  if (!key.startsWith(`ws/${workspaceId.toLowerCase()}/`) || key.split("/").some((part) => part === "" || part === "." || part === "..")) return null;
  return key;
}

/** Pure: whether a copy should be asked for now. */
export function needsWebCopy(row: { status: string; requestedAt: Date | null }, now: Date): boolean {
  if (row.status === "ready") return false;
  if (row.status === "none" || !row.requestedAt) return true;
  return now.getTime() - row.requestedAt.getTime() >= WEB_COPY_RETRY_MS;
}

/** In the scope's brand, of its workspace. */
const inBrand = (scope: AssetScope): SQL => and(eq(assets.brandId, scope.brandId), eq(brands.workspaceId, scope.workspaceId))!;

async function rowsFor(ids: readonly string[], scope: AssetScope) {
  const valid = [...new Set(ids.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))];
  if (valid.length === 0) return [];
  return db
    .select({ id: assets.id, kind: assets.kind, archived: assets.archived, storageUrl: assets.storageUrl, status: assets.webCopyStatus, requestedAt: assets.webCopyRequestedAt, key: assets.webCopyKey })
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .where(and(inArray(assets.id, valid), inBrand(scope)));
}

/** Asks for the web copies these videos are missing. Never throws for a container problem: it is returned as `problem`. */
export async function ensureWebCopies(ids: readonly string[], scope: AssetScope, origin?: string | null): Promise<EnsureResult> {
  const statuses = new Map<string, WebCopyStatus>();
  const now = new Date();
  const todo: Array<{ id: string; original: string }> = [];
  for (const r of await rowsFor(ids, scope)) {
    statuses.set(r.id, (WEB_COPY_STATUSES as readonly string[]).includes(r.status) ? (r.status as WebCopyStatus) : "none");
    const original = originalKeyOf(r.storageUrl, scope.workspaceId);
    if (r.kind !== "video" || r.archived || !original) continue;
    if (needsWebCopy(r, now)) todo.push({ id: r.id, original });
  }
  if (todo.length === 0) return { statuses, problem: null };
  const target = renderTarget();
  const callbackUrl = renderCallbackUrl(origin);
  if (!target || !callbackUrl) return { statuses, problem: RENDER_NOT_SET_UP };

  let problem: string | null = null;
  const cutoff = new Date(now.getTime() - WEB_COPY_RETRY_MS);
  for (const { id, original } of todo) {
    const jobId = randomUUID();
    // Claim the row: only one caller gets to ask, and only while it still needs asking.
    const [claimed] = await db
      .update(assets)
      .set({ webCopyStatus: "pending", webCopyJobId: jobId, webCopyRequestedAt: now, webCopyError: null })
      .where(and(eq(assets.id, id), eq(assets.brandId, scope.brandId), ne(assets.webCopyStatus, "ready"), or(eq(assets.webCopyStatus, "none"), isNull(assets.webCopyRequestedAt), lt(assets.webCopyRequestedAt, cutoff))))
      .returning({ id: assets.id });
    if (!claimed) continue;
    statuses.set(id, "pending");
    const key = buildWebCopyKey({ workspaceId: scope.workspaceId, assetId: id });
    const sent = await postRenderJob(target, {
      kind: "proxy",
      jobId,
      source: { url: presignGet(original, RENDER_LINK_SECONDS) },
      output: { url: presignPut(key, RENDER_LINK_SECONDS), contentType: "video/mp4" },
      callbackUrl,
    });
    if (!sent.ok) {
      problem = sent.error;
      await db.update(assets).set({ webCopyStatus: "failed", webCopyError: sent.error.slice(0, 500) }).where(and(eq(assets.id, id), eq(assets.webCopyJobId, jobId)));
      statuses.set(id, "failed");
    }
  }
  return { statuses, problem };
}

/** The status of each asset's copy in the scope's brand (ids of other brands are left out). */
export async function webCopyStatuses(ids: readonly string[], scope: AssetScope): Promise<Map<string, WebCopyStatus>> {
  const out = new Map<string, WebCopyStatus>();
  for (const r of await rowsFor(ids, scope)) out.set(r.id, r.status === "ready" && r.key ? "ready" : ((WEB_COPY_STATUSES as readonly string[]).includes(r.status) ? (r.status as WebCopyStatus) : "none"));
  return out;
}

/** A short link to an asset's ready web copy, or null (not this brand's, not ready, or the key is not the derived one). */
export async function webCopyLink(assetId: string, scope: AssetScope, seconds: number): Promise<string | null> {
  const [r] = await rowsFor([assetId], scope);
  if (!r || r.status !== "ready" || !isWebCopyKey(r.key, { workspaceId: scope.workspaceId, assetId: r.id })) return null;
  return presignGet(r.key, seconds);
}

/** The container's (already signature-checked) answer to a proxy job. Applied once, and only for the job the row still names. */
export async function applyProxyResult(r: RenderCallback): Promise<{ status: number; body: Record<string, unknown> }> {
  const [row] = await db
    .select({ id: assets.id, status: assets.webCopyStatus, workspaceId: brands.workspaceId })
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .where(eq(assets.webCopyJobId, r.jobId.toLowerCase()))
    .limit(1);
  // Unknown or superseded job: acknowledged, so the container stops retrying, and ignored.
  if (!row) return { status: 200, body: { applied: false, reason: "unknown job" } };
  if (row.status !== "pending") return { status: 200, body: { applied: false, reason: "already handled" } };
  const compute = r.computeSeconds ?? null;
  const settle = (set: Partial<typeof assets.$inferInsert>) =>
    db.update(assets).set(set).where(and(eq(assets.id, row.id), eq(assets.webCopyJobId, r.jobId.toLowerCase()), eq(assets.webCopyStatus, "pending")));
  if (!r.ok) {
    await settle({ webCopyStatus: "failed", webCopyError: (r.error ?? "The web copy could not be made.").slice(0, 500), webCopyComputeSeconds: compute });
    return { status: 200, body: { applied: true, ready: false } };
  }
  const key = buildWebCopyKey({ workspaceId: row.workspaceId, assetId: row.id });
  const head = await headObject(key);
  if (!head || head.size !== r.sizeBytes) {
    await settle({ webCopyStatus: "failed", webCopyError: "The web copy did not arrive whole.", webCopyComputeSeconds: compute });
    return { status: 200, body: { applied: true, ready: false } };
  }
  await settle({ webCopyStatus: "ready", webCopyKey: key, webCopyError: null, webCopySizeBytes: head.size <= 2_147_483_647 ? head.size : null, webCopyComputeSeconds: compute });
  return { status: 200, body: { applied: true, ready: true } };
}
