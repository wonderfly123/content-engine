/**
 * A cut finished on a teammate's own computer (their local Claude Code, the nekter-editor skill), sent
 * through the connector into the Reels review pipeline: Review and edit (/instagram/cuts), then Final
 * review (/instagram/final), then the Calendar. Whether Chats is on or off for the brand does not matter;
 * no thread is made.
 *
 *   start   { title, seconds, sizeBytes, job?, cutId?, coverAt?, ... } -> cut_ref + a one-hour link to PUT the mp4
 *   finish  { cutRef }                                                    -> checks the file arrived whole, then shows it
 *
 * One `reel_cuts` row per (brand, job, cut id). The same cut uploaded again is the next version IN THE SAME
 * ROW: the new file replaces the old one in review, the stage goes back to Review and edit, the reviewer's
 * note, trim and "changes requested" are cleared, and the old file's key goes to `history` (the file stays
 * on R2). A cut that is scheduled or posted cannot take a new version: the person unschedules it first.
 *
 * Until the first upload finishes the row is `pending` and nothing lists it. A later upload in flight sits
 * in `pending` (the column) while the current version stays in review. Each finished version adds one
 * media_objects row (kind "preview", no thread), which is how it counts against the workspace's storage
 * (lib/limits/storage.ts sums media_objects). Every refusal is an AccessError with a plain sentence: the
 * connector shows its message as is.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { AccessError } from "@/lib/auth/workspace";
import { db, schema } from "@/lib/db";
import { appBase, startSchema, storedMusic, withStorage, MAX_CUT_SECONDS, UPLOAD_CONTENT_TYPE, type BrandAccess } from "@/lib/editor/external-cut";
import { storageRoom } from "@/lib/limits/storage";
import { buildReelCutKey } from "@/lib/storage/keys";
import { headObject, presignPut } from "@/lib/storage/r2";
import { postStates, type ReelCutRow, type Tx } from "./stores/cloud";
import { isPictureKind, type CutVersion, type PendingUpload, type UploadedCut } from "./stores/types";

const { mediaObjects, reelCuts } = schema;

export const UPLOAD_LINK_SECONDS = 60 * 60;
/** A started upload can be finished for a day; after that the person starts again. */
export const FINISH_WITHIN_MS = 24 * 60 * 60 * 1000;
/** Same rule as the local job folders and manifest ids. */
const SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
export const DEFAULT_JOB = "uploads";

export const name = (what: string) =>
  z.string().trim().max(120, `Keep ${what} under 120 characters.`).regex(SAFE_NAME, `${what} may only use letters, digits, ".", "_" and "-", and must start with a letter or digit.`);

export const uploadSchema = startSchema.extend({
  job: name("job").optional(),
  cutId: name("cut_id").optional(),
  coverAt: z.number().min(0, "cover_at must be 0 or more.").max(MAX_CUT_SECONDS, "cover_at is past the end of the cut.").optional(),
});
export type StartUploadInput = z.input<typeof uploadSchema>;

export interface UploadStarted {
  cutRef: string;
  version: number;
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
  expiresAt: string;
}

export interface UploadFinished {
  cutRef: string;
  version: number;
  reviewUrl: string;
}

/** Review and edit, where every uploaded cut is first reviewed. */
export const reviewUrl = (): string => `${appBase()}/instagram/cuts`;

export const refuse = (message: string) => new AccessError(403, message);

/** A stable cut id from the title when the uploader gave none: " v2", " v3" are dropped so versions land in one row. */
export function defaultCutId(title: string): string {
  const base = title.trim().replace(/\s+v\d+$/i, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
  return base || "cut";
}

/** Refuses a new version while the current one is on the calendar or already posted. */
export async function refuseWhileScheduled(tx: Tx, row: ReelCutRow): Promise<void> {
  const cut = row.cut;
  if (row.status === "pending" || (cut.stage !== "scheduled" && cut.stage !== "posted")) return;
  const state = cut.postId ? (await postStates(row.brandId, [cut.postId], tx)).get(cut.postId) : cut.stage === "posted" ? "posted" : "gone";
  if (state === "posted") {
    throw refuse(`"${cut.title}" is already posted, so it cannot be replaced. Upload the change as a new cut (a different cut_id).`);
  }
  if (state === "scheduled") {
    throw refuse(`"${cut.title}" is scheduled. Unschedule it first: in Nekter, Final review, open the cut and press Unschedule. Then upload again.`);
  }
}

/** Checks the cut's details, reserves the row (or the next version of it) and returns the link to send the file to. */
export async function startUpload(access: BrandAccess, input: StartUploadInput): Promise<UploadStarted> {
  const parsed = uploadSchema.safeParse(input);
  if (!parsed.success) throw refuse(parsed.error.issues[0]?.message ?? "Those cut details are not valid.");
  const d = parsed.data;
  const job = d.job ?? DEFAULT_JOB;
  const cutId = d.cutId ?? defaultCutId(d.title);
  if (d.coverAt !== undefined && d.coverAt > d.seconds) throw refuse("cover_at is past the end of the cut.");

  const room = await storageRoom(access.workspaceId);
  if (room.full || room.usedBytes + d.sizeBytes > room.limitBytes) {
    throw refuse("This workspace is out of storage for a file this size. Archive or delete files in the app, then try again.");
  }

  const { rowId, version, key } = await db.transaction(async (tx) => {
    const placeholder: UploadedCut = { id: cutId, title: d.title, seconds: d.seconds, mode: d.mode, stage: "cut_review", preview: "" };
    await tx
      .insert(reelCuts)
      .values({ workspaceId: access.workspaceId, brandId: access.brandId, job, cutId, cut: placeholder, status: "pending", uploadedBy: access.userId })
      .onConflictDoNothing({ target: [reelCuts.brandId, reelCuts.job, reelCuts.cutId] });
    const [row] = await tx
      .select()
      .from(reelCuts)
      .where(and(eq(reelCuts.brandId, access.brandId), eq(reelCuts.workspaceId, access.workspaceId), eq(reelCuts.job, job), eq(reelCuts.cutId, cutId)))
      .for("update");
    if (!row) throw refuse("That cut could not be reserved. Try again.");
    await refuseWhileScheduled(tx, row);
    // A picture piece keeps its kind for good: a video cannot take its place (start_carousel_upload has the mirror rule).
    if (row.version > 0 && isPictureKind(row.cut.kind)) {
      throw refuse(`That cut is ${row.cut.kind === "carousel" ? "a carousel" : "a single picture post"}, so a video cannot replace it. Send pictures with start_carousel_upload, or use a different cut_id.`);
    }
    const next = row.version + 1;
    const fileKey = buildReelCutKey({ workspaceId: access.workspaceId, rowId: row.id, version: next });
    const pending: PendingUpload = {
      key: fileKey,
      version: next,
      sizeBytes: d.sizeBytes,
      startedAt: new Date().toISOString(),
      startedBy: access.userId,
      title: d.title,
      seconds: d.seconds,
      mode: d.mode,
      caption: d.caption,
      coverAt: d.coverAt ?? null,
      music: d.music ? storedMusic(d.music) : null,
    };
    await tx.update(reelCuts).set({ pending, updatedAt: row.updatedAt }).where(eq(reelCuts.id, row.id));
    return { rowId: row.id, version: next, key: fileKey };
  });

  const uploadUrl = await withStorage(() => presignPut(key, UPLOAD_LINK_SECONDS));
  return {
    cutRef: rowId,
    version,
    uploadUrl,
    uploadHeaders: { "Content-Type": UPLOAD_CONTENT_TYPE },
    expiresAt: new Date(Date.now() + UPLOAD_LINK_SECONDS * 1000).toISOString(),
  };
}

export const notFound = () => new AccessError(404, "No uploaded cut with that cut_ref belongs to this brand. Use the cut_ref start_cut_upload returned, with the same brand.");

/**
 * Confirms the file arrived whole and puts this version in review, replacing the one before. Calling it again
 * after it worked returns the same answer without changing anything.
 */
export async function finishUpload(access: BrandAccess, cutRef: string): Promise<UploadFinished> {
  const scope = and(eq(reelCuts.id, cutRef.toLowerCase()), eq(reelCuts.brandId, access.brandId), eq(reelCuts.workspaceId, access.workspaceId));
  const [row] = await db.select().from(reelCuts).where(scope).limit(1);
  if (!row) throw notFound();
  const pending = row.pending;
  if (!pending) {
    if (row.status === "ready") return { cutRef: row.id, version: row.version, reviewUrl: reviewUrl() };
    throw refuse("That upload cannot be finished. Start a new one with start_cut_upload.");
  }
  if (pending.kind) throw refuse("That upload is a carousel or picture post. Finish it with finish_carousel_upload.");
  if (Date.now() - Date.parse(pending.startedAt) > FINISH_WITHIN_MS) throw refuse("That upload was started more than a day ago. Start a new one with start_cut_upload.");

  const head = await withStorage(() => headObject(pending.key));
  const again = "Upload it with the curl command from start_cut_upload (the link lasts an hour; start again if it ran out), then call finish_cut_upload again.";
  if (!head) throw refuse(`No video has arrived yet. ${again}`);
  if (head.size !== pending.sizeBytes) throw refuse(`The video that arrived is ${head.size} bytes but size_bytes said ${pending.sizeBytes}. ${again}`);

  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(reelCuts).where(scope).for("update");
    if (!locked) throw notFound();
    // Finished meanwhile by a call racing this one: same answer.
    if (!locked.pending && locked.status === "ready") return { cutRef: locked.id, version: locked.version, reviewUrl: reviewUrl() };
    if (locked.pending?.key !== pending.key) throw refuse("A newer upload of this cut was started meanwhile. Finish that one with finish_cut_upload once its file is uploaded.");
    await refuseWhileScheduled(tx, locked);
    if (locked.version > 0 && isPictureKind(locked.cut.kind)) throw refuse("That cut is a carousel or picture post, so a video cannot replace it. Send pictures with start_carousel_upload, or use a different cut_id.");

    const [media] = await tx
      .insert(mediaObjects)
      .values({
        workspaceId: locked.workspaceId,
        brandId: locked.brandId,
        kind: "preview",
        r2Key: pending.key,
        filename: `${locked.cutId}-v${pending.version}.mp4`,
        contentType: UPLOAD_CONTENT_TYPE,
        sizeBytes: head.size,
        status: "ready",
        uploadedBy: pending.startedBy,
      })
      .returning({ id: mediaObjects.id });

    const old = locked.cut;
    const now = new Date();
    const history: CutVersion[] = [...locked.history];
    if (locked.version > 0 && old.preview) history.push({ version: locked.version, key: old.preview, mediaId: old.mediaId ?? null, replacedAt: now.toISOString() });
    // A fresh start in review: no note, trim, approval or schedule carries over. The caption the reviewer
    // already edited stays unless the upload brings a new one.
    const cut: UploadedCut = {
      id: locked.cutId,
      title: pending.title,
      seconds: pending.seconds,
      mode: pending.mode,
      stage: "cut_review",
      preview: pending.key,
      final: pending.key,
      hook: "",
      hookBurned: "",
      caption: pending.caption.trim() || old.caption || "",
      coverAt: pending.coverAt ?? (locked.version > 0 ? old.coverAt : undefined) ?? 0,
      mediaId: media.id,
      music: pending.music,
      updatedAt: now.toISOString(),
    };
    await tx
      .update(reelCuts)
      .set({ cut, version: pending.version, status: "ready", pending: null, history, uploadedBy: pending.startedBy, updatedAt: now })
      .where(eq(reelCuts.id, locked.id));
    return { cutRef: locked.id, version: pending.version, reviewUrl: reviewUrl() };
  });
}
