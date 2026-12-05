/**
 * A cut finished on someone's own computer (a teammate's local Claude Code) and sent to the app for
 * review IN A CHATS THREAD. From the moment it lands it is an ordinary finished cut: the thread plays it,
 * a person approves it and schedules it with the screens that already exist.
 *
 * The connector no longer starts these: start_cut_upload now sends every cut to the Reels review pipeline
 * (lib/reels/uploads.ts), whether Chats is on or off. `finishExternalCut` stays so an upload started the
 * old way can still be finished, and threads made this way stay readable (lib/editor/cut-list.ts).
 * `startExternalCut` is kept with its tests but has no caller. The shared upload rules (`startSchema`,
 * `withStorage`, `storedMusic`, `appBase`) are reused by lib/reels/uploads.ts.
 *
 *   start   { title, seconds, sizeBytes, ... } -> a one-hour link to PUT the mp4 to
 *   finish  { conversationId, jobId }          -> checks the file arrived whole, then shows the thread
 *
 * Between the two nothing is shown to reviewers. The rows made at `start` are parked so that nothing
 * picks them up, time them out or lists them:
 *   - the job is `failed` with error `upload_pending` and model `external`. `queued` and `running` are
 *     the two states that the stuck-job sweep (jobs.ts recoverStuckEditorJobs) turns into a failed job
 *     with a message in the thread after 65 minutes, and the one-active-job index counts; `failed` is
 *     touched by neither, and `retryOnce` (callback.ts) needs a trigger message, which this job has
 *     none of. The failed-edit alert skips model `external` (lib/alerts/system-alerts.ts).
 *   - the thread is `closed` with reason `upload_pending`, so texts never find it (they look for open
 *     threads) and the thread list leaves it out (conversations/store.ts listThreads).
 * An upload that is never finished stays like that: two small hidden rows and, if the file was sent,
 * one unreferenced object under the job's own preview prefix. Existing cleanup does not cover them
 * (the retention cron only deletes raw clips that have a row), and the file does not count against
 * the workspace's storage, which is summed from media rows.
 *
 * Every refusal is an AccessError with a plain sentence: the connector shows its message as is.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { requireChats, CHATS_DISABLED } from "@/lib/auth/chats";
import { AccessError } from "@/lib/auth/workspace";
import { addMessage } from "@/lib/conversations/store";
import { appUrl } from "@/lib/conversations/texting";
import { db, schema } from "@/lib/db";
import { storageRoom } from "@/lib/limits/storage";
import { SITE } from "@/lib/site";
import { buildPreviewKey } from "@/lib/storage/keys";
import { headObject, presignPut, StorageNotConfiguredError, StorageRequestError } from "@/lib/storage/r2";
import { EXTERNAL_MODEL, UPLOAD_PENDING, UPLOAD_PENDING_REASON } from "./external-marks";
import { MAX_FINAL_BYTES } from "./phone-final";
import { uploadedMusicSchema, type EditorManifest, type StoredCutMusic, type UploadedMusic } from "./manifest";

const { conversations, editorJobs, mediaObjects } = schema;

const UPLOAD_LINK_SECONDS = 60 * 60;
/** A started upload can be finished for a day; after that the person starts again. */
const FINISH_WITHIN_MS = 24 * 60 * 60 * 1000;
const CUT_ID = "cut-1";
const FILE_NAME = "uploaded-cut.mp4";
export const UPLOAD_CONTENT_TYPE = "video/mp4";
/** The longest cut accepted (the phone's limit too); the manifest itself allows an hour. */
export const MAX_CUT_SECONDS = 600;
export const READY_MESSAGE = "Here's a cut made on a teammate's computer. Watch it, then approve it or schedule it. Notes left in this chat go back to whoever made it.";

/** The brand the caller was already checked against (the connector's `requireBrand`), and who they are. */
export interface BrandAccess {
  workspaceId: string;
  brandId: string;
  userId: string;
}

export const startSchema = z.object({
  title: z.string().trim().min(1, "Give the cut a title.").max(200, "Keep the title under 200 characters."),
  seconds: z.number().positive("seconds must be more than 0.").max(MAX_CUT_SECONDS, `A cut can be at most ${MAX_CUT_SECONDS} seconds.`),
  sizeBytes: z.number().int().positive("size_bytes must be the file's size in bytes.").max(MAX_FINAL_BYTES, "The file is over 500 MB. Export it smaller."),
  mode: z.enum(["music", "voice"]),
  caption: z.string().max(5000, "Keep the caption under 5000 characters.").default(""),
  hookOptions: z.array(z.string().max(500, "Keep each hook under 500 characters.")).max(20, "At most 20 hook options.").default([]),
  music: uploadedMusicSchema.optional(),
  contentType: z.literal(UPLOAD_CONTENT_TYPE, { message: "Only mp4 video is accepted (content type video/mp4)." }).default(UPLOAD_CONTENT_TYPE),
});
export type StartExternalCutInput = z.input<typeof startSchema>;

/** What `start` was told, kept on the job (its `request` column) until `finish`. */
const declaredSchema = startSchema.omit({ contentType: true });

export interface ExternalCutUpload {
  conversationId: string;
  jobId: string;
  uploadUrl: string;
  uploadHeaders: Record<string, string>;
  expiresAt: string;
}

export interface ExternalCutResult {
  conversationId: string;
  reviewUrl: string;
}

/** The app's own address (APP_URL), else the production host. */
export function appBase(): string {
  return process.env.APP_URL?.trim() ? appUrl() : `https://${SITE.appHost}`;
}

/** The page where the thread is reviewed. */
export function reviewUrlFor(conversationId: string): string {
  return `${appBase()}/chats/${conversationId}`;
}

const refuse = (message: string) => new AccessError(403, message);

/** Turns a storage failure into a sentence the connector can show. */
export async function withStorage<T>(work: () => Promise<T> | T): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) throw refuse("File storage is not set up on this app yet, so a cut cannot be uploaded.");
    if (err instanceof StorageRequestError) throw refuse("File storage did not answer. Try again in a moment.");
    throw err;
  }
}

async function requireChatsOn(brandId: string): Promise<void> {
  try {
    await requireChats({ brandId });
  } catch (err) {
    if (err instanceof AccessError && err.message === CHATS_DISABLED) {
      throw refuse("Chats are turned off for this brand, so there is nowhere to review an uploaded cut. Ask an organization admin to turn Chats on for the brand, then try again.");
    }
    throw err;
  }
}

/** Checks the cut's details, makes the hidden thread and job, and returns the link to send the file to. */
export async function startExternalCut(access: BrandAccess, input: StartExternalCutInput): Promise<ExternalCutUpload> {
  const parsed = startSchema.safeParse(input);
  if (!parsed.success) throw refuse(parsed.error.issues[0]?.message ?? "Those cut details are not valid.");
  const { contentType: _contentType, ...declared } = parsed.data;
  await requireChatsOn(access.brandId);

  const room = await storageRoom(access.workspaceId);
  if (room.full || room.usedBytes + declared.sizeBytes > room.limitBytes) {
    throw refuse("This organization is out of storage for a file this size. Archive or delete files in the app, then try again.");
  }

  const jobId = randomUUID();
  const conversationId = await db.transaction(async (tx) => {
    const [thread] = await tx
      .insert(conversations)
      .values({
        workspaceId: access.workspaceId,
        brandId: access.brandId,
        kind: "reel",
        status: "closed",
        closedReason: UPLOAD_PENDING_REASON,
        closedAt: new Date(),
        startedVia: "app",
        startedBy: access.userId,
        title: declared.title,
      })
      .returning({ id: conversations.id });
    await tx.insert(editorJobs).values({
      id: jobId,
      workspaceId: access.workspaceId,
      conversationId: thread.id,
      brandId: access.brandId,
      kind: "first_cut",
      status: "failed",
      error: UPLOAD_PENDING,
      request: JSON.stringify(declared),
      model: EXTERNAL_MODEL,
    });
    return thread.id;
  });

  const key = buildPreviewKey({ workspaceId: access.workspaceId, conversationId, jobId, filename: FILE_NAME });
  const uploadUrl = await withStorage(() => presignPut(key, UPLOAD_LINK_SECONDS));
  return {
    conversationId,
    jobId,
    uploadUrl,
    uploadHeaders: { "Content-Type": UPLOAD_CONTENT_TYPE },
    expiresAt: new Date(Date.now() + UPLOAD_LINK_SECONDS * 1000).toISOString(),
  };
}

/** The upload this brand started, or the refusal. Another brand's ids look the same as ones that do not exist. */
async function ownJob(access: BrandAccess, conversationId: string, jobId: string) {
  const [job] = await db
    .select()
    .from(editorJobs)
    .where(and(eq(editorJobs.id, jobId.toLowerCase()), eq(editorJobs.conversationId, conversationId.toLowerCase())))
    .limit(1);
  if (!job || job.workspaceId !== access.workspaceId || job.brandId !== access.brandId || job.model !== EXTERNAL_MODEL) {
    throw new AccessError(404, "No uploaded cut with those ids belongs to this brand. Use the ids start_cut_upload returned, with the same brand.");
  }
  return job;
}

/**
 * Confirms the file arrived whole and makes the cut reviewable. Calling it again after it worked
 * returns the same answer without changing anything.
 */
export async function finishExternalCut(access: BrandAccess, input: { conversationId: string; jobId: string }): Promise<ExternalCutResult> {
  const job = await ownJob(access, input.conversationId, input.jobId);
  const result: ExternalCutResult = { conversationId: job.conversationId, reviewUrl: reviewUrlFor(job.conversationId) };
  if (job.status !== "failed") return result; // done or approved: already finished
  if (job.error !== UPLOAD_PENDING) throw refuse("That upload cannot be finished. Start a new one with start_cut_upload.");
  if (Date.now() - job.createdAt.getTime() > FINISH_WITHIN_MS) throw refuse("That upload was started more than a day ago. Start a new one with start_cut_upload.");
  await requireChatsOn(access.brandId);

  const declared = declaredSchema.safeParse(safeJson(job.request));
  if (!declared.success) throw refuse("That upload's details are missing. Start a new one with start_cut_upload.");
  const key = buildPreviewKey({ workspaceId: job.workspaceId, conversationId: job.conversationId, jobId: job.id, filename: FILE_NAME });
  const head = await withStorage(() => headObject(key));
  const upload = "Upload it with the curl command from start_cut_upload (the link lasts an hour; start again if it ran out), then call finish_cut_upload again.";
  if (!head) throw refuse(`No video has arrived yet. ${upload}`);
  if (head.size !== declared.data.sizeBytes) throw refuse(`The video that arrived is ${head.size} bytes but size_bytes said ${declared.data.sizeBytes}. ${upload}`);

  const [thread] = await db.select().from(conversations).where(eq(conversations.id, job.conversationId)).limit(1);
  const uploadedBy = thread?.startedBy ?? access.userId;
  const d = declared.data;
  await db.transaction(async (tx) => {
    // Only the call that moves the job out of its parked state goes on; one racing it finds nothing here.
    const now = new Date();
    const [claimed] = await tx
      .update(editorJobs)
      .set({ status: "done", error: null, request: `Uploaded from a computer: ${d.title}`, startedAt: job.createdAt, finishedAt: now, updatedAt: now })
      .where(and(eq(editorJobs.id, job.id), eq(editorJobs.status, "failed"), eq(editorJobs.error, UPLOAD_PENDING)))
      .returning({ id: editorJobs.id });
    if (!claimed) return;
    const [media] = await tx
      .insert(mediaObjects)
      .values({
        workspaceId: job.workspaceId,
        brandId: job.brandId,
        conversationId: job.conversationId,
        kind: "preview",
        r2Key: key,
        filename: FILE_NAME,
        contentType: UPLOAD_CONTENT_TYPE,
        sizeBytes: head.size,
        status: "ready",
        uploadedBy,
      })
      .returning({ id: mediaObjects.id });
    const manifest: EditorManifest = {
      cuts: [{ id: CUT_ID, title: d.title, seconds: d.seconds, mode: d.mode, preview: { key, mediaId: media.id }, edl: [], hookOptions: d.hookOptions, caption: d.caption, script: null, coverAt: 0, music: d.music ? storedMusic(d.music) : null }],
    };
    await tx.update(editorJobs).set({ manifest }).where(eq(editorJobs.id, job.id));
    await tx.update(conversations).set({ status: "open", closedReason: null, closedAt: null, updatedAt: now }).where(eq(conversations.id, job.conversationId));
    await addMessage({ conversationId: job.conversationId, direction: "out", channel: "app", body: READY_MESSAGE, editorJobId: job.id }, tx);
  });
  return result;
}

/** The track an uploaded cut named, as the thread shows it. The library is untouched: the server never has the audio. */
export function storedMusic(m: UploadedMusic): StoredCutMusic {
  return { title: m.title, start: m.start, silent: null, source: m.source, recordingId: m.recording_id.toLowerCase(), ...(m.artist ? { artist: m.artist } : {}) };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
