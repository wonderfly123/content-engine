/**
 * Keeping a cut's cloud copy of its video current when a new file is made on the owner's machine (Edit clips
 * re-render, restore original, a final render recorded by the editor and pushed with `reel:sync push`).
 *
 * The local file named by `cut.local.preview` / `cut.local.final` is uploaded to a new R2 key, then, under the
 * row lock, it becomes the row's current `preview` / `final`: version + 1, the old key goes to `history` (the
 * object stays on R2), one media_objects row counts the new file against the workspace's storage (as
 * `finishUpload` does), and `local.uploaded` records the file's size and mtime. Review state is NOT reset:
 * unlike a connector re-upload, this is the same cut in the same review.
 *
 * If the upload fails, the local change stands and the row records `cloudStale` (which file, when, why); the
 * row keeps the older cloud file. `reel:sync push` and the next local change retry.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { storageRoom } from "@/lib/limits/storage";
import { resolveInCuts } from "@/lib/reels/store";
import { buildReelCutKey } from "@/lib/storage/keys";
import { putObjectFile } from "@/lib/storage/r2";
import { stampOf } from "./local-files";
import type { CloudStale, CutScope, CutVersion, FileStamp, UploadedCut } from "./types";

const { mediaObjects, reelCuts } = schema;

export type CloudFile = "preview" | "final";

export type CloudFileResult = { ok: true; key: string; version: number } | { ok: false; error: string };

export interface Replacement {
  cut: UploadedCut;
  history: CutVersion[];
  version: number;
}

/**
 * Pure: the row after `which` became `key`. The old key goes to history unless the other file still uses it
 * (a connector upload stores one key as both preview and final).
 */
export function replaceKey(
  input: { cut: UploadedCut; history: CutVersion[]; version: number },
  which: CloudFile,
  key: string,
  mediaId: string,
  stamp: FileStamp,
  now: Date,
): Replacement {
  const cut: UploadedCut = structuredClone(input.cut);
  const history = [...input.history];
  const old = which === "preview" ? cut.preview : cut.final;
  const oldMedia = which === "preview" ? cut.mediaId : cut.finalMediaId ?? (cut.final === cut.preview ? cut.mediaId : undefined);
  const stillUsed = old && (which === "preview" ? cut.final === old : cut.preview === old);
  if (old && !stillUsed) history.push({ version: input.version, key: old, mediaId: oldMedia ?? null, replacedAt: now.toISOString() });
  if (which === "preview") {
    // The finished file keeps the shared key: it takes over that key's media row too.
    if (stillUsed && !cut.finalMediaId && cut.mediaId) cut.finalMediaId = cut.mediaId;
    cut.preview = key;
    cut.mediaId = mediaId;
  } else {
    cut.final = key;
    cut.finalMediaId = mediaId;
  }
  cut.local = { ...cut.local, uploaded: { ...cut.local?.uploaded, [which]: stamp } };
  if (cut.cloudStale) {
    const rest: CloudStale = { ...cut.cloudStale };
    delete rest[which];
    if (rest.preview || rest.final) cut.cloudStale = rest;
    else delete cut.cloudStale;
  }
  return { cut, history, version: input.version + 1 };
}

/** Pure: the cut with `which` marked as behind its local file. */
export function markedStale(cut: UploadedCut, which: CloudFile, error: string, now: Date): UploadedCut {
  return { ...cut, cloudStale: { ...cut.cloudStale, [which]: true, at: now.toISOString(), error: error.slice(0, 300) } };
}

const scoped = (scope: Pick<CutScope, "brandId" | "workspaceId">, ref: string) =>
  and(eq(reelCuts.id, ref), eq(reelCuts.brandId, scope.brandId), eq(reelCuts.workspaceId, scope.workspaceId), eq(reelCuts.status, "ready"));

/** Records that the cloud copy of `which` is behind the local file (the row's review state is untouched). */
export async function markCloudStale(scope: Pick<CutScope, "brandId" | "workspaceId">, ref: string, which: CloudFile, error: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(reelCuts).where(scoped(scope, ref)).for("update");
    if (!row) return;
    await tx.update(reelCuts).set({ cut: markedStale(row.cut, which, error, new Date()) }).where(eq(reelCuts.id, row.id));
  });
}

/**
 * Uploads the cut's local `which` file and makes it the row's current one. Never throws for an upload problem:
 * it answers `{ ok: false }` and the row records `cloudStale`. The caller has already checked access and that
 * the cut has local files here.
 */
export async function pushLocalFile(scope: Pick<CutScope, "brandId" | "workspaceId">, ref: string, which: CloudFile): Promise<CloudFileResult> {
  const [row] = await db.select().from(reelCuts).where(scoped(scope, ref)).limit(1);
  if (!row) return { ok: false, error: "cut not found" };
  const relative = row.cut.local?.[which];
  try {
    if (!relative) throw new Error(`this cut has no local ${which} file`);
    const full = resolveInCuts(row.job, relative);
    const stamp = await stampOf(full);
    if (!stamp || stamp.size === 0) throw new Error(`the local ${which} file is missing`);
    const room = await storageRoom(row.workspaceId);
    if (room.full || room.usedBytes + stamp.size > room.limitBytes) throw new Error("the organization is out of storage for this file");
    const key = buildReelCutKey({ workspaceId: row.workspaceId, rowId: row.id, version: row.version + 1 });
    await putObjectFile(key, full, "video/mp4");
    return await db.transaction(async (tx): Promise<CloudFileResult> => {
      const [locked] = await tx.select().from(reelCuts).where(scoped(scope, ref)).for("update");
      if (!locked) return { ok: false, error: "cut not found" };
      // Changed again while this one was uploading: the newer file is uploaded by whoever changed it.
      if (locked.cut.local?.[which] !== relative) return { ok: false, error: "the file changed while it was uploading" };
      const [media] = await tx
        .insert(mediaObjects)
        .values({
          workspaceId: locked.workspaceId,
          brandId: locked.brandId,
          kind: "preview",
          r2Key: key,
          filename: `${locked.cutId}-v${locked.version + 1}${which === "final" ? "-final" : ""}.mp4`,
          contentType: "video/mp4",
          sizeBytes: stamp.size,
          status: "ready",
          uploadedBy: locked.uploadedBy,
        })
        .returning({ id: mediaObjects.id });
      const next = replaceKey(locked, which, key, media.id, { path: relative, ...stamp }, new Date());
      await tx.update(reelCuts).set({ cut: next.cut, history: next.history, version: next.version }).where(eq(reelCuts.id, locked.id));
      return { ok: true, key, version: next.version };
    });
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await markCloudStale(scope, ref, which, error).catch(() => undefined);
    return { ok: false, error };
  }
}
