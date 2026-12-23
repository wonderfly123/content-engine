/**
 * A cut finished on a teammate's own computer (their local Claude Code, the nekter-editor skill), sent
 * through the connector into the Reels review pipeline: Review and edit (/instagram/cuts), then Final
 * review (/instagram/final), then the Calendar. Whether Chats is on or off for the brand does not matter;
 * no thread is made.
 *
 *   start   { title, seconds, sizeBytes, job?, cutId?, coverAt?, ... } -> cut_ref + a one-hour link to PUT the mp4
 *   finish  { cutRef, clips? }                                            -> checks the file arrived whole, then shows it
 *
 * `clips` (optional, on finish) is the cut's shot list by library asset id (lib/reels/upload-clips.ts). With it the
 * cut can be edited in the app with no computer; without it the stored list is cleared, so the video and the list
 * always match. Web copies of those library videos are asked for right away (lib/assets/web-copy.ts).
 *
 * `hook` (optional, on start or finish, finish's wins) suggests the opening text with its settings, and `captions`
 * (optional, on finish) the caption lines tied to the clips' own seconds (lib/reels/upload-text.ts). Both only with
 * `clips`: they are kept as settings (nothing is burned in), the reviewer sees them on Review and edit, and Accept
 * renders them in. Without `clips` the editor burns them into the video as before.
 *
 * A video that already has the words in it records them as burned (lib/reels/burned-words.ts), so Accept renders only
 * what the reviewer changes: a cloud render's own record (`fromRender.words`, which also fills whatever finish leaves
 * out), or an uploaded file finished with `words_in_video`.
 *
 * `bed` (optional, on start) declares the cut's sound bed: its music and voice-over without any shot's own sound, as
 * long as the video, sent to a second link next to the video. Finish checks it arrived whole and keeps it with the clip
 * list (`clips.bed`, one more media row so it counts against storage); a clip list with a shot that keeps its own sound
 * is refused without one. Renders play the bed under the shots.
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
import { ensureWebCopies } from "@/lib/assets/web-copy";
import { BED_CONTENT_TYPES, buildBuilderBrandPrefix, buildReelBedKey, buildReelCutKey, type BedContentType } from "@/lib/storage/keys";
import { copyObject, headObject, presignPut } from "@/lib/storage/r2";
import { postStates, type ReelCutRow, type Tx } from "./stores/cloud";
import { isPictureKind, type CloudClip, type CutVersion, type PendingUpload, type UploadedCut } from "./stores/types";
import { brandTextPalette } from "./brand-text-color";
import { finishWords, type BurnedWords } from "./burned-words";
import { captionStyleOf, type CutCaptions } from "./captions";
import type { TextPalette } from "./text-style";
import { checkUploadClips } from "./upload-clips";
import { checkUploadCaptions, checkUploadHook, uploadCaptionsStyleSchema, type UploadHookInput } from "./upload-text";
import { DEFAULT_HOOK_PLACEMENT, clampHookSeconds } from "./hook-placement";

const { mediaObjects, reelCuts } = schema;

export const UPLOAD_LINK_SECONDS = 60 * 60;
/** A started upload can be finished for a day; after that the person starts again. */
export const FINISH_WITHIN_MS = 24 * 60 * 60 * 1000;
/** Same rule as the local job folders and manifest ids. */
const SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
export const DEFAULT_JOB = "uploads";

export const name = (what: string) =>
  z.string().trim().max(120, `Keep ${what} under 120 characters.`).regex(SAFE_NAME, `${what} may only use letters, digits, ".", "_" and "-", and must start with a letter or digit.`);

/** Largest sound bed accepted. */
export const MAX_BED_BYTES = 50 * 1024 * 1024;

export const bedSchema = z.object({
  sizeBytes: z.number().int().positive("The bed's size_bytes must be its size in bytes.").max(MAX_BED_BYTES, "The bed is over 50 MB. Export it smaller."),
  contentType: z.enum(Object.keys(BED_CONTENT_TYPES) as [BedContentType, ...BedContentType[]], { message: "The bed must be audio/mp4, audio/mpeg or audio/wav." }),
});

export const uploadSchema = startSchema.extend({
  job: name("job").optional(),
  cutId: name("cut_id").optional(),
  coverAt: z.number().min(0, "cover_at must be 0 or more.").max(MAX_CUT_SECONDS, "cover_at is past the end of the cut.").optional(),
  /** The cut's music and voice-over without any shot's own sound, uploaded next to the video (needed with sound shots in `clips`). */
  bed: bedSchema.optional(),
});
export type StartUploadInput = z.input<typeof uploadSchema> & {
  /** A suggested opening text with its settings (lib/reels/upload-text.ts); kept until finish, used only with clips. */
  hook?: Partial<Record<keyof UploadHookInput, unknown>>;
  /**
   * A finished cloud render of this brand's (lib/builder/job-state.ts finishedRender): its video, and its sound bed (declare
   * it as `bed`, audio/mp4, with the bed's size), are copied to this version's keys inside storage, so no file is uploaded.
   */
  fromRender?: { videoKey: string; bedKey?: string | null; words?: BurnedWords | null };
};

/** What finish_cut_upload may send besides the clip list. */
export interface FinishExtras {
  hook?: Partial<Record<keyof UploadHookInput, unknown>>;
  captions?: unknown;
  captionsStyle?: unknown;
  /** The uploaded video already has exactly this hook and these captions in its picture. */
  wordsInVideo?: boolean;
}

export const TEXT_NEEDS_CLIPS =
  "The opening text (hook) and captions are sent as settings only with clips, so the app can render them. Without clips, burn them into the video and leave them out " +
  "(an upload started with hook is finished with clips, or started again without it).";

export const WORDS_NEED_CLIPS =
  "words_in_video says the uploaded video already has the hook and captions in it, so it goes with clips and with hook or captions. Pass them, or leave words_in_video out.";
export const RENDER_HAS_NO_WORDS = "That render has no opening text or captions in it, so leave words_in_video out.";

export interface UploadStarted {
  cutRef: string;
  version: number;
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
  /** Where to PUT the sound bed, when one was declared. */
  bedUploadUrl?: string;
  bedUploadHeaders?: Record<string, string>;
  expiresAt: string;
  /** True when the video (and bed) were copied from a cloud render: nothing is left to upload. */
  copied?: boolean;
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
  const hook = checkUploadHook(input.hook ?? {});
  const from = input.fromRender;
  if (from) {
    const prefix = buildBuilderBrandPrefix(access);
    if (!from.videoKey.startsWith(prefix) || (from.bedKey && !from.bedKey.startsWith(prefix))) throw refuse("That render does not belong to this brand.");
    if (from.bedKey && !d.bed) throw refuse("The render has a sound bed, so the upload must declare it.");
  }
  const job = d.job ?? DEFAULT_JOB;
  const cutId = d.cutId ?? defaultCutId(d.title);
  if (d.coverAt !== undefined && d.coverAt > d.seconds) throw refuse("cover_at is past the end of the cut.");

  const room = await storageRoom(access.workspaceId);
  if (room.full || room.usedBytes + d.sizeBytes + (d.bed?.sizeBytes ?? 0) > room.limitBytes) {
    throw refuse("This organization is out of storage for a file this size. Archive or delete files in the app, then try again.");
  }

  const { rowId, version, key, bedKey } = await db.transaction(async (tx) => {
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
    const bed = d.bed ? { key: buildReelBedKey({ workspaceId: access.workspaceId, rowId: row.id, version: next, contentType: d.bed.contentType }), sizeBytes: d.bed.sizeBytes, contentType: d.bed.contentType } : null;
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
      ...(d.hookOptions.length ? { hookOptions: d.hookOptions } : {}),
      ...(bed ? { bed } : {}),
      ...(hook ? { hook } : {}),
      ...(from ? { words: from.words ?? null } : {}),
    };
    await tx.update(reelCuts).set({ pending, updatedAt: row.updatedAt }).where(eq(reelCuts.id, row.id));
    return { rowId: row.id, version: next, key: fileKey, bedKey: bed?.key ?? null };
  });

  const uploadUrl = await withStorage(() => presignPut(key, UPLOAD_LINK_SECONDS));
  const bedUploadUrl = bedKey ? await withStorage(() => presignPut(bedKey, UPLOAD_LINK_SECONDS)) : null;
  // A cloud render is already in storage: copy it to the version's keys, so finish_cut_upload finds it as if it had been uploaded.
  if (from) {
    await withStorage(() => copyObject(from.videoKey, key));
    if (from.bedKey && bedKey) await withStorage(() => copyObject(from.bedKey!, bedKey));
  }
  return {
    cutRef: rowId,
    version,
    ...(from ? { copied: true } : {}),
    uploadUrl,
    uploadHeaders: { "Content-Type": UPLOAD_CONTENT_TYPE },
    ...(bedUploadUrl && d.bed ? { bedUploadUrl, bedUploadHeaders: { "Content-Type": d.bed.contentType } } : {}),
    expiresAt: new Date(Date.now() + UPLOAD_LINK_SECONDS * 1000).toISOString(),
  };
}

/** The drafts, with a suggested opening text first when it is not one of them (so the picker shows it selected). */
function hookOptionsWith(options: string[], hook: string | undefined): { hookOptions?: string[] } {
  const all = hook && !options.includes(hook) ? [hook, ...options].slice(0, 20) : options;
  return all.length ? { hookOptions: all } : {};
}

/**
 * The cut's captions: the lines sent (checked), else the ones a cloud render was given. A style sent says only what it
 * changes from that render's.
 */
function finishCaptions(extras: FinishExtras, source: CutCaptions | null, list: CloudClip[], palette: TextPalette): CutCaptions | null {
  const sent = extras.captionsStyle;
  const style = source && (sent === undefined || sent === null || (typeof sent === "object" && !Array.isArray(sent))) ? { ...source.style, ...sent } : sent;
  if (extras.captions !== undefined && extras.captions !== null) return checkUploadCaptions(extras.captions, style, list, palette);
  if (!source) return null;
  const parsed = uploadCaptionsStyleSchema.safeParse(style);
  if (!parsed.success) throw refuse(parsed.error.issues[0]?.message ?? "captions_style is not valid.");
  return { ...source, style: captionStyleOf({ ...source.style, ...parsed.data }, palette) };
}

export const notFound = () => new AccessError(404, "No uploaded cut with that cut_ref belongs to this brand. Use the cut_ref start_cut_upload returned, with the same brand.");

/**
 * Confirms the file arrived whole and puts this version in review, replacing the one before. Calling it again
 * after it worked returns the same answer without changing anything. `clips` is the shot list by library asset
 * (checked against this brand's library); leaving it out clears any list the earlier version had.
 */
export async function finishUpload(access: BrandAccess, cutRef: string, clips?: unknown, extras: FinishExtras = {}): Promise<UploadFinished> {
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
  const given = checkUploadHook(extras.hook ?? {}) ?? pending.hook ?? null;
  const hasCaptions = extras.captions !== undefined && extras.captions !== null;
  const hasStyle = extras.captionsStyle !== undefined && extras.captionsStyle !== null;
  const render = pending.words ?? null;
  // A render's words are recorded already; the flag only speaks for a file the person uploaded.
  const inVideo = extras.wordsInVideo === true && !render;
  if (extras.wordsInVideo === true && pending.words === null) throw refuse(RENDER_HAS_NO_WORDS);
  if (inVideo && (!clips || (!given && !hasCaptions))) throw refuse(WORDS_NEED_CLIPS);
  if (!clips && (given || hasCaptions || hasStyle)) throw refuse(TEXT_NEEDS_CLIPS);
  const list: CloudClip[] | null = clips === undefined || clips === null ? null : await checkUploadClips(access, clips, pending.seconds, Boolean(pending.bed));
  const palette = await brandTextPalette(access.brandId);
  const captions = list ? finishCaptions(extras, render?.source ?? null, list, palette) : null;
  const words = finishWords({ given, render, inVideo, captions, list, seconds: pending.seconds, palette });
  const hook = words.hook;

  const head = await withStorage(() => headObject(pending.key));
  const again = "Upload it with the curl command from start_cut_upload (the link lasts an hour; start again if it ran out), then call finish_cut_upload again.";
  if (!head) throw refuse(`No video has arrived yet. ${again}`);
  if (head.size !== pending.sizeBytes) throw refuse(`The video that arrived is ${head.size} bytes but size_bytes said ${pending.sizeBytes}. ${again}`);
  // The bed is checked (and kept) only with a clip list: a render is the only thing that plays it.
  const bed = list && pending.bed ? pending.bed : null;
  if (bed) {
    const bedHead = await withStorage(() => headObject(bed.key));
    const bedAgain = "Upload it with the bedUploadUrl from start_cut_upload (the link lasts an hour; start again if it ran out), then call finish_cut_upload again.";
    if (!bedHead) throw refuse(`No sound bed has arrived yet. ${bedAgain}`);
    if (bedHead.size !== bed.sizeBytes) throw refuse(`The sound bed that arrived is ${bedHead.size} bytes but the bed's size_bytes said ${bed.sizeBytes}. ${bedAgain}`);
  }

  const finished = await db.transaction(async (tx) => {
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
    // The bed counts against the workspace's storage like the video: one more media row (no thread).
    if (bed) {
      await tx.insert(mediaObjects).values({
        workspaceId: locked.workspaceId,
        brandId: locked.brandId,
        kind: "preview",
        r2Key: bed.key,
        filename: `${locked.cutId}-v${pending.version}-bed.${BED_CONTENT_TYPES[bed.contentType]}`,
        contentType: bed.contentType,
        sizeBytes: bed.sizeBytes,
        status: "ready",
        uploadedBy: pending.startedBy,
      });
    }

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
      // The opening text is the reviewer's starting choice; `hookBurned` is only what is in the video already.
      hook: hook?.value ?? "",
      hookBurned: words.text?.value ?? "",
      ...(hook ? {
        hookSeconds: clampHookSeconds(hook.seconds ?? DEFAULT_HOOK_PLACEMENT.seconds, pending.seconds),
        ...(hook.pos ? { hookPos: hook.pos } : {}),
        ...(hook.size !== undefined ? { hookSize: hook.size } : {}),
        ...(hook.color !== undefined ? { hookColor: hook.color } : {}),
        ...(hook.width !== undefined ? { hookWidth: hook.width } : {}),
      } : {}),
      caption: pending.caption.trim() || old.caption || "",
      coverAt: pending.coverAt ?? (locked.version > 0 ? old.coverAt : undefined) ?? 0,
      mediaId: media.id,
      music: pending.music,
      ...(hookOptionsWith(pending.hookOptions ?? [], hook?.value)),
      ...(list ? { clips: { list, ...(bed ? { bed } : {}), ...(words.text ? { burned: words.text } : {}), ...(words.captions ? { burnedCaptions: words.captions } : {}) } } : {}),
      ...(captions ? { captions } : {}),
      updatedAt: now.toISOString(),
    };
    await tx
      .update(reelCuts)
      .set({ cut, version: pending.version, status: "ready", pending: null, history, uploadedBy: pending.startedBy, updatedAt: now })
      .where(eq(reelCuts.id, locked.id));
    return { cutRef: locked.id, version: pending.version, reviewUrl: reviewUrl() };
  });
  // The editor plays the shots from web copies: ask for them now so they are ready when someone opens Edit clips.
  // The upload has already succeeded; a problem here only means they are asked for again when the editor opens.
  if (list) await ensureWebCopies(list.map((c) => c.assetId), access).catch((err) => console.warn(`[reels] web copies for ${cutRef} not asked for: ${(err as Error).message}`));
  return finished;
}
