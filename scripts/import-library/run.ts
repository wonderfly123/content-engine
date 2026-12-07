/**
 * The real import (--execute): make the events (one small AI call for each new one), then for each planned file
 * upload the original to R2, make its thumbnail and the picture the AI looks at, file the asset row under its event,
 * and tag it with Haiku (logos are filed without tagging). Bounded concurrency; one failed file never stops the
 * others; the cost guard stops the run before the ceiling; re-running skips what is done (the asset id and keys are
 * derived from the brand and path, and the row is unique per brand and path).
 *
 * --frames=cloud: a video is not opened here at all. Its original goes to R2, its row is filed, and the Cloudflare frames
 * container makes its pictures; the app tags it on the callback (lib/library-import/cloud-frames.ts says how the cost
 * limits apply). Photos are made and tagged here as always.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { and, eq, isNotNull, or } from "drizzle-orm";
import { tagEventFacts } from "@/lib/assets/event-facts";
import { ensureEvent, fillEventFacts, findEventByName, type EventRow } from "@/lib/assets/events";
import { embedAsset } from "@/lib/assets/embed";
import { buildTags, tagAsset, tagColumns, type TagContext } from "@/lib/assets/tagging";
import type { TagVocabulary } from "@/lib/assets/tag-vocabulary";
import { orientationOf } from "@/lib/assets/vocab";
import { db, schema } from "@/lib/db";
import { norm } from "@/lib/library-import/config";
import { CostGuard, ESTIMATED_EVENT_FACTS_USD, estimateTagUsd } from "@/lib/library-import/cost-guard";
import { deterministicAssetId, resolveInside } from "@/lib/library-import/paths";
import { eventKey, type EventSummary, type ScannedFile } from "@/lib/library-import/plan";
import type { RunReport } from "@/lib/library-import/report";
import { frameKey, requestDescribe } from "@/lib/media/describe";
import type { CloudCap } from "@/lib/library-import/cloud-frames";
import { replacedOriginalHashes } from "@/lib/library-replace/db";
import { buildLibraryKey } from "@/lib/storage/keys";
import { FINISHED_PATH_PREFIX } from "@/lib/assets/finished";
import { headObject, presignGet, R2_URI_PREFIX } from "@/lib/storage/r2";
import { prepareMedia } from "./media";
import { putBuffer, putFile } from "./upload";

const { assets, assetEvents, brands } = schema;
const MAX_INT = 2_147_483_647;

export interface Target {
  brandId: string;
  slug: string;
  workspaceId: string;
  name: string;
  description: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The brand by id or slug. A slug shared by two workspaces needs WORKSPACE_ID (or the id). */
export async function resolveBrand(ref: string): Promise<Target> {
  const match = UUID.test(ref) ? eq(brands.id, ref.toLowerCase()) : eq(brands.slug, ref);
  const workspace = process.env.WORKSPACE_ID;
  const rows = await db
    .select({ brandId: brands.id, slug: brands.slug, workspaceId: brands.workspaceId, name: brands.name, description: brands.description })
    .from(brands)
    .where(workspace ? and(match, eq(brands.workspaceId, workspace)) : match)
    .limit(3);
  if (rows.length === 0) throw new Error(`No brand matches "${ref}".`);
  if (rows.length > 1) throw new Error(`More than one brand matches "${ref}"; pass its id, or set WORKSPACE_ID.`);
  return rows[0];
}

/** Paths already filed for the brand (read only). */
export async function importedPaths(brandId: string): Promise<Set<string>> {
  const rows = await db.select({ p: assets.sourcePath }).from(assets).where(and(eq(assets.brandId, brandId), isNotNull(assets.sourcePath)));
  return new Set(rows.flatMap((r) => (r.p ? [r.p] : [])));
}

/**
 * Content fingerprints (MD5) of the brand's non-archived assets (read only), plus those of originals replaced by a smaller
 * copy (asset_replaced_files.old_md5): such an original is already in the library, as its copy, and is not imported again.
 */
export async function libraryHashes(brandId: string): Promise<Set<string>> {
  const rows = await db.selectDistinct({ h: assets.contentMd5 }).from(assets).where(and(eq(assets.brandId, brandId), eq(assets.archived, false), isNotNull(assets.contentMd5)));
  const out = new Set(rows.flatMap((r) => (r.h ? [r.h] : [])));
  for (const h of await replacedOriginalHashes(brandId)) out.add(h);
  return out;
}

/** The brand's "deleted in the app" lists: paths and content fingerprints (read only), and taking entries off them. */
export { forgetDeletedImportHashes, forgetDeletedImportPaths, readDeletedImportHashes, readDeletedImportPaths } from "@/lib/assets/import-skip";

export interface RunInput {
  root: string;
  items: ScannedFile[];
  /** The events of the items, with the month and date derived from their footage. */
  events: EventSummary[];
  /** The config's reviewed names for new events (lib/library-import/name-map.ts). */
  eventNames: ReadonlyMap<string, string>;
  target: Target;
  apiKey: string;
  guard: CostGuard;
  /** The brand's fixed tag list. */
  vocabulary: TagVocabulary;
  concurrency: number;
  retagFailed: boolean;
  /** MD5 of a planned file's bytes (cached from the planning pass, so no second read of the folder). */
  md5: (rel: string) => Promise<string>;
  /** --frames=cloud: the container makes videos' pictures, at most this many this run. Absent = local ffmpeg. */
  cloud?: CloudCap;
}

/** Hands a filed video to the frames container (the app tags it on the callback). True when the job was taken. */
export async function sendToCloud(assetId: string): Promise<boolean> {
  await requestDescribe(assetId, null);
  const [row] = await db.select({ status: assets.describeStatus }).from(assets).where(eq(assets.id, assetId)).limit(1);
  return row?.status === "pending";
}

type Image = Parameters<typeof tagAsset>[1];
type TagWith = (assetId: string, ctx: TagContext, image: Image, kind: "image" | "video", lead: string[], label: string) => Promise<void>;

const short = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/https?:\/\/\S+/g, "[url]").slice(0, 200);

/** A readable title for a logo, which is never sent to the AI: its file name without extension. */
const logoLabel = (rel: string): string => basename(rel).replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim() || "Logo";

async function pool<T>(items: readonly T[], size: number, stop: () => boolean, fn: (item: T, index: number) => Promise<void>): Promise<number> {
  let next = 0;
  let reached = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (!stop()) {
        const i = next++;
        if (i >= items.length) return;
        reached++;
        await fn(items[i], i);
      }
    }),
  );
  return reached;
}

/** Makes the events the run needs; each NEW one gets its client and type from one small AI call (empty, unedited facts only). */
async function prepareEvents(input: RunInput, report: RunReport): Promise<Map<string, EventRow>> {
  const rows = new Map<string, EventRow>();
  for (const ev of input.events) {
    // An event that exists is never renamed; a new one takes the reviewed name from the config when there is one.
    const known = await findEventByName(input.target.brandId, ev.name);
    const { event, created } = known ? { event: known, created: false } : await ensureEvent(input.target.brandId, { name: input.eventNames.get(norm(ev.name)) ?? ev.name, month: ev.month, eventDate: ev.eventDate });
    rows.set(ev.key, event);
    if (!created) continue;
    report.eventsCreated++;
    if (!input.guard.tryReserve(ESTIMATED_EVENT_FACTS_USD)) continue;
    const out = await tagEventFacts(input.apiKey, ev.name, input.target.name);
    input.guard.settle(ESTIMATED_EVENT_FACTS_USD, out.usage.costUsd);
    if (out.ok) {
      await fillEventFacts(event.id, { client: out.facts.client, eventType: out.facts.eventType });
      report.eventFactsFilled++;
    } else console.log(`Event facts for "${ev.name}" failed: ${out.error}`);
  }
  return rows;
}

export async function runImport(input: RunInput): Promise<RunReport> {
  const { root, items, target, apiKey, guard } = input;
  const started = Date.now();
  const report: RunReport = {
    attempted: 0, imported: 0, tagged: 0, tagFailed: 0, uploadedBytes: 0, skippedExisting: 0, failed: [], stoppedByCost: false, notReached: 0, spentUsd: 0, seconds: 0,
    eventsCreated: 0, eventFactsFilled: 0, duplicatesSkipped: 0, deletedSkipped: 0, inLibrarySkipped: 0,
  };
  let interrupted = false;
  const onSigint = () => {
    interrupted = true;
    console.log("\nStopping after the files in flight finish...");
  };
  process.on("SIGINT", onSigint);

  const tagWith: TagWith = async (assetId, ctx, image, kind, lead, label) => {
    const projected = estimateTagUsd(kind);
    const out = await tagAsset(apiKey, image, { ...ctx, vocabulary: input.vocabulary }, kind === "video", { allowRetry: () => guard.canSpend(projected) });
    guard.settle(projected, out.usage.costUsd);
    if (out.ok) {
      await db.update(assets).set(tagColumns(out.record, out.usage, { sheet: kind === "video", fallbackLabel: label, tags: buildTags(lead, out.record), vocabulary: input.vocabulary })).where(eq(assets.id, assetId));
      await embedAsset(assetId); // the search vector (skipped without a Voyage key; never throws)
      report.tagged++;
    } else {
      await db.update(assets).set({ describeStatus: "failed", describeError: out.error.slice(0, 500) }).where(eq(assets.id, assetId));
      report.tagFailed++;
    }
  };

  try {
    const eventRows = await prepareEvents(input, report);

    const doFile = async (f: ScannedFile, n: number): Promise<void> => {
      const tagged = f.kind !== "logo";
      const tagKind = f.kind === "video" ? "video" : "image";
      const projected = tagged ? estimateTagUsd(tagKind) : 0;
      const cloud = input.cloud && f.kind === "video" ? input.cloud : null;
      if (cloud && !cloud.take()) return;
      if (!guard.tryReserve(projected)) {
        cloud?.giveBack();
        return;
      }
      let sent = false;
      report.attempted++;
      const ev = eventRows.get(eventKey(f.event!.name))!;
      const assetId = deterministicAssetId(target.brandId, f.rel);
      const tmp = await mkdtemp(join(tmpdir(), "library-import-"));
      let reserved = true;
      try {
        const abs = resolveInside(root, f.rel);
        // In the cloud the video is never read here: the container makes its pictures from the stored original.
        const prepared = cloud ? null : await prepareMedia(abs, f.type, tmp);
        const key = buildLibraryKey({ workspaceId: target.workspaceId, assetId, filename: basename(f.rel) });
        const thumbKey = frameKey(target.workspaceId, assetId, "thumb");
        const viewKey = frameKey(target.workspaceId, assetId, "sheet");
        const uploaded = await putFile(key, abs, f.bytes, f.type.mime);
        if (prepared) {
          await putBuffer(thumbKey, prepared.thumb, "image/jpeg");
          if (tagged) await putBuffer(viewKey, prepared.view, "image/jpeg");
        }
        if (uploaded) report.uploadedBytes += f.bytes;

        const contentMd5 = await input.md5(f.rel);
        const lead = [ev.name, ev.month].filter((x): x is string => !!x);
        const [row] = await db
          .insert(assets)
          .values({
            id: assetId,
            brandId: target.brandId,
            kind: f.kind,
            // Until the AI names it: the event, never the file name (a logo, which the AI never sees, keeps its file's name).
            label: tagged ? ev.name : logoLabel(f.rel),
            tags: lead,
            storageUrl: `${R2_URI_PREFIX}${key}`,
            thumbnailUrl: prepared ? `${R2_URI_PREFIX}${thumbKey}` : null,
            durationSec: prepared?.durationSec ? Math.round(prepared.durationSec) : null,
            width: prepared?.width ?? null,
            height: prepared?.height ?? null,
            orientation: orientationOf(prepared?.width, prepared?.height),
            mimeType: f.type.mime,
            sizeBytes: f.bytes <= MAX_INT ? f.bytes : null,
            contentMd5,
            source: "uploaded",
            sourcePath: f.rel,
            eventId: ev.id,
            capturedAt: f.capturedAt ? new Date(f.capturedAt) : null,
            captureSource: f.captureSource,
            section: f.section,
            describeStatus: tagged ? "pending" : null,
          })
          .onConflictDoNothing()
          .returning({ id: assets.id });
        if (!row) {
          report.skippedExisting++;
          return;
        }
        report.imported++;
        if (cloud) {
          reserved = false;
          sent = true;
          // Counted at its estimate: the real call happens in the app, after the callback.
          let queued = false;
          try {
            queued = await sendToCloud(assetId);
          } finally {
            guard.settle(projected, queued ? projected : 0);
          }
          if (queued) report.framesQueued = (report.framesQueued ?? 0) + 1;
          else report.tagFailed++;
        } else if (prepared && tagged) {
          reserved = false; // tagWith settles the reservation
          await tagWith(assetId, { brandName: target.name, brandContext: target.description, event: { name: ev.name, month: ev.month, client: ev.client, eventType: ev.eventType, notes: ev.notes }, sheet: tagKind === "video" }, { type: "base64", data: prepared.view.toString("base64") }, tagKind, lead, ev.name);
        }
        console.log(`[${n + 1}/${items.length}] ${f.rel}`);
      } catch (err) {
        report.failed.push({ rel: f.rel, error: short(err) });
        console.log(`[${n + 1}/${items.length}] FAILED ${f.rel}: ${short(err)}`);
      } finally {
        if (cloud && !sent) cloud.giveBack();
        if (reserved) guard.release(projected);
        await rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      }
    };

    const reached = await pool(input.items, input.concurrency, () => interrupted || guard.hitCeiling, doFile);
    report.notReached = items.length - reached;
    if (input.retagFailed && !interrupted && !guard.hitCeiling) await retagFailed(input, tagWith, report);
    if (input.cloud) {
      report.framesQueued ??= 0;
      report.framesCapped = input.cloud.capped;
    }
  } finally {
    process.off("SIGINT", onSigint);
  }
  report.stoppedByCost = guard.hitCeiling;
  report.spentUsd = guard.spentUsd;
  report.seconds = (Date.now() - started) / 1000;
  return report;
}

/** Files imported earlier whose tagging failed: look again at their stored picture. Logos are never tagged. */
async function retagFailed(input: RunInput, tagWith: TagWith, report: RunReport): Promise<void> {
  const { target, guard } = input;
  const rows = await db
    .select({ asset: assets, event: assetEvents })
    .from(assets)
    .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
    .where(and(eq(assets.brandId, target.brandId), isNotNull(assets.sourcePath), or(eq(assets.describeStatus, "failed"), eq(assets.describeStatus, "pending"))));
  console.log(`Tagging again: ${rows.length} imported files without tags.`);
  for (const { asset: row, event } of rows) {
    if (row.kind === "logo" || row.kind === "audio") continue;
    const kind = row.kind === "video" ? "video" : "image";
    // A finished video filed from a cut is not an imported file (no original on disk, and its inherited tags need the app's rules): left for "Tag again" in the app.
    if (row.sourcePath?.startsWith(FINISHED_PATH_PREFIX)) {
      console.log(`SKIPPED ${row.sourcePath}: a finished video; use "Tag again" in the app.`);
      continue;
    }
    const sheetKey = frameKey(target.workspaceId, row.id, "sheet");
    // A video sent to the container whose pictures never came back has no stored sheet: in the cloud, ask again.
    if (input.cloud && kind === "video" && !(await headObject(sheetKey))) {
      if (!input.cloud.take()) continue;
      const projected = estimateTagUsd(kind);
      if (!guard.tryReserve(projected)) {
        input.cloud.giveBack();
        break;
      }
      let queued = false;
      try {
        queued = await sendToCloud(row.id);
      } catch (err) {
        report.failed.push({ rel: row.sourcePath ?? row.id, error: short(err) });
      } finally {
        guard.settle(projected, queued ? projected : 0);
      }
      if (queued) report.framesQueued = (report.framesQueued ?? 0) + 1;
      continue;
    }
    if (!guard.tryReserve(estimateTagUsd(kind))) break;
    const url = presignGet(sheetKey, 3600);
    const lead = event ? [event.name, event.month].filter((x): x is string => !!x) : [];
    await tagWith(row.id, { brandName: target.name, brandContext: target.description, event: event ? { name: event.name, month: event.month, client: event.client, eventType: event.eventType, notes: event.notes } : null, sheet: kind === "video", finished: kind === "video" && row.section === "finished_edits" }, { type: "url", url }, kind, lead, row.label).catch((err) => {
      report.failed.push({ rel: row.sourcePath ?? row.id, error: short(err) });
    });
  }
}
