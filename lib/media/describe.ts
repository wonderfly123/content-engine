/**
 * Every uploaded clip lands in the brand's Assets library, described and tagged by AI:
 *
 *   clip ready (lib/media/optimize.ts) -> addClipToLibrary: an `assets` row (r2://, tagged with its project)
 *   requestDescribe -> POST CF_FRAMES_URL (or MODAL_FRAMES_URL) { jobId, assetId, sourceUrl, sheetUrl, thumbUrl, callbackUrl }
 *   worker (workers/frames on Cloudflare, or workers/optimize/app.py `frames` on Modal) -> 6 frames tiled into a sheet
 *   + a thumbnail -> PUT -> POST /api/media/frames
 *   applyFramesResult -> Claude looks at the sheet -> title, description, tags
 *
 * Images skip the worker: Claude looks at the image itself. Claude Haiku 4.5 (lib/assets/tagging.ts) gives a
 * title, a short description, content tags, shot type, setting and people; tags also carry the
 * project (or event) it came from, never words from the file name.
 * Like naming, it uses the workspace's own Anthropic key; without one the clip is filed untagged.
 * Nothing here ever blocks an upload or an edit: every failure is recorded on the row and logged.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { appUrl } from "@/lib/conversations/texting";
import { cloudflareFramesTarget, decideVideoFrames, framesTarget, modalFramesTarget, NO_FRAMES, useModalForTagging } from "@/lib/assets/frames-plan";
import { ffmpegAvailable, prepareVideo } from "@/lib/assets/local-media";
import { HEIC_TOO_LARGE, isHeicFile } from "@/lib/assets/heic";
import { makeStillPictures, maxPictureBytes, readOriginal, writePicture } from "@/lib/assets/pictures";
import { keepEditedAttributes } from "@/lib/assets/attributes";
import { keptMeta, ownTags, retagColumns } from "@/lib/assets/retag";
import { UNREADABLE_PICTURE } from "@/lib/assets/upload-rules";
import { isFinishedAsset } from "@/lib/assets/posted";
import { orientationOf } from "@/lib/assets/vocab";
import { MAX_PIXELS } from "@/lib/assets/video-size";
import { buildTags, tagAsset, tagColumns, TAG_MODEL } from "@/lib/assets/tagging";
import { vocabularyFor } from "@/lib/assets/tag-vocabulary";
import { assetColumns, type AssetData } from "@/lib/assets/columns";
import { embedAsset } from "@/lib/assets/embed";
import { anthropicKeyFor, recordIfPlatform } from "@/lib/credentials/platform";
import { activeTagModel } from "@/lib/assets/tag-prompt";
import { db, schema } from "@/lib/db";
import { conversations } from "@/lib/db/schema-conversations";
import { frameKey } from "@/lib/storage/keys";
import { headObject, presignGet, presignPut, R2_URI_PREFIX } from "@/lib/storage/r2";
import type { MediaRow } from "./access";

const { assets, assetEvents, brands } = schema;

export const DESCRIBE_MODEL = TAG_MODEL;
export const FRAMES_CALLBACK_PATH = "/api/media/frames";
const LINK_SECONDS = 60 * 60;
const QUEUED_LINK_SECONDS = 24 * 60 * 60;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_INT = 2_147_483_647;

type AssetRow = AssetData;

/** A link the worker or Claude can fetch: r2://<key> becomes a presigned GET; anything else as is. */
const fetchable = (storageUrl: string, seconds: number) => (storageUrl.startsWith(R2_URI_PREFIX) ? presignGet(storageUrl.slice(R2_URI_PREFIX.length), seconds) : storageUrl);

/** Where an asset's contact sheet and thumbnail live: ws/<workspace>/frames/<asset>-sheet.jpg. */
export { frameKey };

/**
 * Files a ready clip in its brand's library (once: the clip's id is unique there) and starts its
 * description. Clips without a brand, or not raw footage, are left out. Never throws.
 */
export async function addClipToLibrary(m: MediaRow, origin?: string | null): Promise<string | null> {
  try {
    if (!m.brandId || m.kind !== "raw" || m.status !== "ready" || m.deletedAt) return null;
    const [thread] = m.conversationId
      ? await db.select({ title: conversations.title }).from(conversations).where(eq(conversations.id, m.conversationId)).limit(1)
      : [];
    const project = thread?.title?.trim() || null;
    const [row] = await db
      .insert(assets)
      .values({
        brandId: m.brandId,
        kind: "video",
        label: project ?? m.filename,
        tags: project ? [project] : [],
        storageUrl: `${R2_URI_PREFIX}${m.r2Key}`,
        mimeType: m.contentType,
        sizeBytes: m.sizeBytes <= MAX_INT ? m.sizeBytes : null,
        source: "uploaded",
        mediaObjectId: m.id,
      })
      .onConflictDoNothing()
      .returning({ id: assets.id });
    if (!row) return null;
    await requestDescribe(row.id, origin, { quiet: true });
    return row.id;
  } catch (err) {
    console.warn(`[describe] could not file clip ${m.id} in the library: ${(err as Error).message}`);
    return null;
  }
}

async function setStatus(id: string, status: "pending" | "done" | "failed", error: string | null, jobId?: string | null) {
  await db
    .update(assets)
    .set({ describeStatus: status, describeError: error?.slice(0, 500) ?? null, ...(jobId !== undefined ? { describeJobId: jobId } : {}) })
    .where(eq(assets.id, id));
}

export interface DescribeOptions {
  /** The caller has nobody to tell (an uploaded chat clip): when no frames can be made, leave the asset untagged without a failure on the row. */
  quiet?: boolean;
  /** "Tag again": the AI's earlier title, caption, tags and rating are replaced (hand edits are kept, lib/assets/retag.ts). */
  replace?: boolean;
}

/**
 * Starts (or restarts) an asset's description. Photos and graphics: the stored tagging picture (made by the browser or
 * the importer; rebuilt here with sharp when missing), else the file itself. Videos: the contact sheet, wherever it
 * came from (lib/assets/frames-plan.ts): the browser's, else the Cloudflare frames container when it is set up, else
 * one ffmpeg builds on a machine that has it, else the Modal frames worker only when TAGGING_USE_MODAL=1.
 */
export async function requestDescribe(assetId: string, origin?: string | null, opts: DescribeOptions = {}): Promise<void> {
  const [row] = await db
    .select({ asset: assetColumns, workspaceId: brands.workspaceId })
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .where(eq(assets.id, assetId))
    .limit(1);
  if (!row) return;
  const { asset, workspaceId } = row;

  if (asset.kind === "image" || asset.kind === "graphic") {
    await setStatus(asset.id, "pending", null, null);
    // An imported or app-uploaded photo has its tagging picture stored (a camera original can be too big, or a HEIC); look at that.
    if (asset.sourcePath && !(await headObject(frameKey(workspaceId, asset.id, "sheet")))) {
      const rebuilt = await rebuildStillPictures(asset, workspaceId);
      if (!rebuilt.ok) {
        await setStatus(asset.id, "failed", rebuilt.error ?? UNREADABLE_PICTURE);
        return;
      }
    }
    const url = asset.sourcePath ? presignGet(frameKey(workspaceId, asset.id, "sheet"), LINK_SECONDS) : fetchable(asset.storageUrl, LINK_SECONDS);
    await describeAndSave(asset, workspaceId, url, opts);
    return;
  }
  // Logos are brand files, not footage: no AI tagging, so they are never sent to Claude.
  if (asset.kind !== "video") return;

  const callbackUrl = `${appUrl(origin)}${FRAMES_CALLBACK_PATH}`;
  const route = decideVideoFrames({
    haveSheet: Boolean(await headObject(frameKey(workspaceId, asset.id, "sheet"))),
    onVercel: Boolean(process.env.VERCEL),
    ffmpeg: await ffmpegAvailable(),
    cloudflareConfigured: cloudflareFramesTarget() !== null,
    callbackReachable: callbackUrl.startsWith("https://"),
    useModal: useModalForTagging(),
    modalConfigured: modalFramesTarget() !== null,
  });
  if (route === "tag_now" || route === "ffmpeg") {
    await setStatus(asset.id, "pending", null, null);
    if (route === "ffmpeg" && !(await buildFramesLocally(asset, workspaceId))) {
      if (opts.quiet) await db.update(assets).set({ describeStatus: null, describeError: null }).where(eq(assets.id, asset.id));
      else await setStatus(asset.id, "failed", NO_FRAMES);
      return;
    }
    await describeAndSave(asset, workspaceId, presignGet(frameKey(workspaceId, asset.id, "sheet"), LINK_SECONDS), opts);
    return;
  }
  // The container and Modal take the same request; only the address and the secret differ.
  const config = framesTarget(route);
  if (route === "none" || !config) {
    if (!opts.quiet) await setStatus(asset.id, "failed", NO_FRAMES, null);
    return;
  }
  const jobId = randomUUID();
  // The container queues jobs (a bulk import can wait an hour or more for a runner), so its links live longer.
  const linkSeconds = route === "cloudflare" ? QUEUED_LINK_SECONDS : 2 * LINK_SECONDS;
  await setStatus(asset.id, "pending", null, jobId);
  try {
    const res = await fetch(config.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${config.secret}` },
      body: JSON.stringify({
        jobId,
        assetId: asset.id,
        sourceUrl: fetchable(asset.storageUrl, linkSeconds),
        sheetUrl: presignPut(frameKey(workspaceId, asset.id, "sheet"), linkSeconds),
        thumbUrl: presignPut(frameKey(workspaceId, asset.id, "thumb"), linkSeconds),
        callbackUrl,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!res.ok) await setStatus(asset.id, "failed", `The frames worker refused the job (HTTP ${res.status}).`);
  } catch (err) {
    await setStatus(asset.id, "failed", `The frames worker could not be reached (${(err as Error).name}).`);
  }
}

/**
 * Builds a video's contact sheet and thumbnail on this machine with ffmpeg (reading the stored file through a short-lived
 * link, or `source`, a local file with the same bytes) and stores them. Pictures only: it never tags.
 */
async function buildFramesLocally(asset: AssetRow, workspaceId: string, source?: string): Promise<boolean> {
  const tmp = await mkdtemp(join(tmpdir(), "describe-"));
  try {
    const p = await prepareVideo(source ?? fetchable(asset.storageUrl, 2 * LINK_SECONDS), tmp);
    const thumbKey = frameKey(workspaceId, asset.id, "thumb");
    if (!(await writePicture(frameKey(workspaceId, asset.id, "sheet"), p.view)) || !(await writePicture(thumbKey, p.thumb))) return false;
    await db
      .update(assets)
      .set({
        thumbnailUrl: `${R2_URI_PREFIX}${thumbKey}`,
        ...(asset.durationSec == null && p.durationSec ? { durationSec: Math.round(p.durationSec) } : {}),
        ...(asset.width == null && p.width && p.height ? { width: p.width, height: p.height, orientation: orientationOf(p.width, p.height) } : {}),
      })
      .where(eq(assets.id, asset.id));
    return true;
  } catch (err) {
    console.warn(`[describe] frames for ${asset.id} could not be made locally (${(err as Error).name})`);
    return false;
  } finally {
    await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * The picture half of the frames path on its own: a video's thumbnail and contact sheet made again with ffmpeg on this
 * machine, WITHOUT the AI (no title, description, tags or people change; describe_status is not touched). For a stored
 * file that was replaced by a copy with the same timeline (scripts/replace-asset-files.ts). The frames container's
 * callback (applyFramesResult) always tags, so it is not used here. `source`: a local file with the asset's current bytes.
 */
export async function remakeVideoPictures(assetId: string, opts: { source?: string } = {}): Promise<{ ok: boolean; error?: string }> {
  const [row] = await db
    .select({ asset: assetColumns, workspaceId: brands.workspaceId })
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .where(eq(assets.id, assetId))
    .limit(1);
  if (!row) return { ok: false, error: "no such asset" };
  if (row.asset.kind !== "video") return { ok: false, error: "not a video" };
  if (!(await ffmpegAvailable())) return { ok: false, error: "ffmpeg is not available on this machine" };
  return (await buildFramesLocally(row.asset, row.workspaceId, opts.source)) ? { ok: true } : { ok: false, error: NO_FRAMES };
}

/** A photo's thumbnail and tagging picture, rebuilt from the stored original (a HEIC is converted to JPEG first; not above 40 MB, HEIC 60 MB). */
async function rebuildStillPictures(asset: AssetRow, workspaceId: string): Promise<{ ok: boolean; error?: string }> {
  const file = { name: asset.sourcePath ?? asset.storageUrl, mime: asset.mimeType };
  try {
    if (!asset.storageUrl.startsWith(R2_URI_PREFIX)) return { ok: false };
    if ((asset.sizeBytes ?? 0) > maxPictureBytes(file)) return { ok: false, error: isHeicFile(file) ? HEIC_TOO_LARGE : undefined };
    const made = await makeStillPictures(await readOriginal(asset.storageUrl.slice(R2_URI_PREFIX.length)), file);
    const thumbKey = frameKey(workspaceId, asset.id, "thumb");
    const ok = (await writePicture(frameKey(workspaceId, asset.id, "sheet"), made.view)) && (await writePicture(thumbKey, made.thumb));
    if (ok) {
      const facts = asset.width == null && made.width ? { width: made.width, height: made.height, orientation: orientationOf(made.width, made.height) } : {};
      if (!asset.thumbnailUrl || Object.keys(facts).length) await db.update(assets).set({ ...(asset.thumbnailUrl ? {} : { thumbnailUrl: `${R2_URI_PREFIX}${thumbKey}` }), ...facts }).where(eq(assets.id, asset.id));
    }
    return { ok };
  } catch (err) {
    return { ok: false, error: isHeicFile(file) ? (err as Error).message : undefined };
  }
}

const framesResultSchema = z.object({
  jobId: z.string().uuid(),
  assetId: z.string().uuid(),
  ok: z.boolean(),
  durationSec: z.number().nonnegative().nullable().optional(),
  // The displayed size from the Cloudflare container; the Modal worker does not send it.
  width: z.number().int().min(1).max(MAX_PIXELS).nullable().optional(),
  height: z.number().int().min(1).max(MAX_PIXELS).nullable().optional(),
  error: z.string().nullable().optional(),
});

/** Size columns to fill from the worker's report: only the ones the row has no value for (the browser's or importer's stay). */
export function sizeToFill(
  row: { width: number | null; height: number | null; orientation: string | null },
  reported: { width?: number | null; height?: number | null },
): { width?: number; height?: number; orientation?: string } {
  const out: { width?: number; height?: number; orientation?: string } = {};
  if (row.width == null && reported.width) out.width = reported.width;
  if (row.height == null && reported.height) out.height = reported.height;
  const o = row.orientation == null ? orientationOf(out.width ?? row.width, out.height ?? row.height) : null;
  if (o) out.orientation = o;
  return out;
}

/** The worker's (already signature-checked) callback. Applied once: the job id must still be current. */
export async function applyFramesResult(payload: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const parsed = framesResultSchema.safeParse(payload);
  if (!parsed.success) return { status: 400, body: { error: "invalid" } };
  const r = parsed.data;
  const [row] = await db
    .select({ asset: assetColumns, workspaceId: brands.workspaceId })
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .where(and(eq(assets.id, r.assetId.toLowerCase()), eq(assets.describeJobId, r.jobId.toLowerCase())))
    .limit(1);
  if (!row) return { status: 404, body: { error: "unknown_job" } };
  if (row.asset.describeStatus !== "pending") return { status: 200, body: { applied: false, reason: "already handled" } };
  if (!r.ok) {
    await setStatus(row.asset.id, "failed", r.error ?? "Taking frames failed.");
    return { status: 200, body: { applied: true, described: false } };
  }
  await db
    .update(assets)
    .set({
      thumbnailUrl: `${R2_URI_PREFIX}${frameKey(row.workspaceId, row.asset.id, "thumb")}`,
      ...(r.durationSec ? { durationSec: Math.round(r.durationSec) } : {}),
      ...sizeToFill(row.asset, r),
    })
    .where(eq(assets.id, row.asset.id));
  const described = await describeAndSave(row.asset, row.workspaceId, presignGet(frameKey(row.workspaceId, row.asset.id, "sheet"), LINK_SECONDS));
  return { status: 200, body: { applied: true, described } };
}

// ---- The AI part ----------------------------------------------------------------------------------

async function describeAndSave(asset: AssetRow, workspaceId: string, imageUrl: string, opts: DescribeOptions = {}): Promise<boolean> {
  const [brand] = await db.select({ name: brands.name, slug: brands.slug, description: brands.description }).from(brands).where(eq(brands.id, asset.brandId)).limit(1);
  const [thread] = asset.mediaObjectId
    ? await db
        .select({ title: conversations.title })
        .from(schema.mediaObjects)
        .innerJoin(conversations, eq(conversations.id, schema.mediaObjects.conversationId))
        .where(eq(schema.mediaObjects.id, asset.mediaObjectId))
        .limit(1)
    : [];
  const project = thread?.title?.trim() || null;
  // The workspace's own key, or the platform key while the workspace is under its allowance (lib/credentials/platform.ts).
  const resolved = await anthropicKeyFor(workspaceId, "asset_tagging").catch(() => null);
  const key = resolved?.key;
  if (!key) {
    await setStatus(asset.id, "failed", "No Anthropic key is connected for this organization.");
    return false;
  }
  const sheet = asset.kind === "video";
  // The brand's fixed tag list (config/tagging), else the generic one.
  const vocabulary = vocabularyFor(brand?.slug);
  // The event's name and month live on the event (lib/assets/events.ts).
  // Its client, type and the owner's notes go to the tagger too (the notes win over a guess at the product).
  const [event] = asset.eventId
    ? await db.select({ name: assetEvents.name, month: assetEvents.month, client: assetEvents.client, eventType: assetEvents.eventType, notes: assetEvents.notes }).from(assetEvents).where(eq(assetEvents.id, asset.eventId)).limit(1)
    : [];
  const finished = isFinishedAsset(asset);
  const out = await tagAsset(
    key,
    { type: "url", url: imageUrl },
    { brandName: brand?.name ?? null, brandContext: brand?.description ?? null, event: event ?? null, project, sheet, finished: finished && sheet, vocabulary },
    sheet,
  );
  await recordIfPlatform(resolved, { workspaceId, purpose: "asset_tagging", model: activeTagModel(), inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens });
  if (!out.ok) {
    await setStatus(asset.id, "failed", out.error);
    return false;
  }
  // The event (or project) it came from leads the tags; tags the person typed themselves stay after the AI's.
  const lead = event ? [event.name, event.month] : [project];
  // The AI's earlier tags are replaced; what a person added stays. (An asset with no record of its AI tags keeps all of them.)
  if (opts.replace) {
    // "Tag again": the AI's earlier words go, what a person edited or added stays (the same rules as --retag).
    const row = { id: asset.id, kind: asset.kind, label: asset.label, description: asset.description, tags: asset.tags, usabilityStatus: asset.usabilityStatus, usabilityScore: asset.usabilityScore, aiJson: asset.aiJson, sourcePath: asset.sourcePath, eventName: event?.name ?? null, eventMonth: event?.month ?? null };
    await db.update(assets).set(retagColumns(row, out.record, out.usage, { vocabulary, sheet, lead: lead.filter((x): x is string => !!x) })).where(eq(assets.id, asset.id));
    await embedAsset(asset.id);
    return true;
  }
  // First tagging, or a retry of one that failed: whatever a person put on it before (a batch tag chosen at upload) stays. A
  // legacy asset (described before the AI's tags were recorded) keeps every tag past the lead.
  const leadTags = lead.filter((x): x is string => !!x);
  const own = asset.aiJson && !asset.aiJson.aiTags ? asset.tags.filter((t) => !leadTags.includes(t) && t !== "finished-cut") : ownTags(asset.tags, leadTags, asset.aiJson);
  const record = keepEditedAttributes(asset.aiJson, out.record);
  const tags = buildTags(lead, record, own);
  await db
    .update(assets)
    .set(tagColumns(record, out.usage, { sheet, fallbackLabel: asset.label, tags, vocabulary, keep: keptMeta(own, asset.aiJson) }))
    .where(eq(assets.id, asset.id));
  // Tagged: the title, sentence and tags are new, so the search vector is made (or made again). Never fails the tagging.
  await embedAsset(asset.id);
  return true;
}
