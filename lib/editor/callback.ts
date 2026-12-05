/**
 * The editor worker's (already signature-checked) result for one job. Idempotent: only a job that
 * is still `running` is applied, once; any later or repeated callback is acknowledged and ignored.
 *
 * Nothing the worker says is taken on trust: every preview key must sit under that job's own
 * prefix and exist in storage, every clip an edit list names must be a raw clip of that thread (or
 * a library clip of the same workspace and brand that the job was sent), every track a cut's music
 * names must be the platform's or that workspace's own (or a new one from Epidemic Sound whose file
 * sits under the job's own prefix; it then joins the brand's library), and the media rows
 * (workspace, thread, brand, size) are built here from the job and storage.
 */
import { and, desc, eq, inArray, isNotNull, isNull, lt, or } from "drizzle-orm";
import { addMessage } from "@/lib/conversations/store";
import { db, schema } from "@/lib/db";
import { isJobPreviewKey } from "@/lib/storage/keys";
import { addEpidemicTrack, usableTracks } from "@/lib/music/library";
import { headObject } from "@/lib/storage/r2";
import { getJob, type EditorJobRow } from "./jobs";
import { callbackSchema, type EditorCallback, type EditorManifest, type EditorUsage, type WorkerManifest, type WorkerNewTrack } from "./manifest";
import { lastInbound, postEditorMessage, textMember, watchLink } from "./notify";
import { startEditorJob } from "./submit";

const { conversations, editorJobs, mediaObjects } = schema;

export const FAILED_MESSAGE = "Sorry, I couldn't finish this edit. Send your request again to retry.";
export const RETRY_MESSAGE = "That edit hit a snag, so I'm trying it once more. Nothing for you to do.";
const DEFAULT_REPLY = "Here's your cut. Tell me what to change, or approve it.";

export interface CallbackOutcome {
  status: number;
  body: Record<string, unknown>;
}

class AlreadyHandled extends Error {}

const isUniqueViolation = (err: unknown) => {
  const e = err as { code?: string; cause?: { code?: string }; message?: string } | null;
  return e?.code === "23505" || e?.cause?.code === "23505" || /duplicate key|unique constraint/i.test(e?.message ?? "");
};

const usageFields = (usage: EditorUsage | null | undefined) => ({
  usage: usage ?? null,
  costUsd: usage ? usage.costUsd.toFixed(6) : null,
});

/** Fails a running job (with its usage, so the real cost is recorded either way) and says so in the thread. */
async function fail(job: EditorJobRow, error: string, usage: EditorUsage | null | undefined): Promise<boolean> {
  const now = new Date();
  const [row] = await db
    .update(editorJobs)
    .set({ status: "failed", error: error.slice(0, 2000), finishedAt: now, updatedAt: now, ...usageFields(usage) })
    .where(and(eq(editorJobs.id, job.id), eq(editorJobs.status, "running")))
    .returning();
  if (!row) return false;
  const [thread] = await db.select().from(conversations).where(eq(conversations.id, job.conversationId)).limit(1);
  if (!thread) return true;
  // A crashed edit is tried once more by itself before anyone is asked to send it again.
  if (await retryOnce(row)) await postEditorMessage(thread, RETRY_MESSAGE);
  else await postEditorMessage(thread, FAILED_MESSAGE);
  return true;
}

/**
 * Starts the failed job's request again, the first time that request fails. Not for a campaign's
 * plan items (lib/campaigns/run.ts makes those), and never a second time for the same request.
 */
async function retryOnce(job: EditorJobRow): Promise<boolean> {
  if (!job.triggerMessageId || job.campaignItemId) return false;
  const failures = await db
    .select({ id: editorJobs.id })
    .from(editorJobs)
    .where(and(eq(editorJobs.conversationId, job.conversationId), eq(editorJobs.triggerMessageId, job.triggerMessageId), eq(editorJobs.status, "failed")));
  if (failures.length !== 1) return false;
  try {
    return (await startEditorJob(job.conversationId, job.triggerMessageId, undefined, { retry: true })).queued;
  } catch (err) {
    console.warn(`[editor] could not retry job ${job.id}: ${(err as Error).message}`);
    return false;
  }
}

/**
 * Preview rows a revision may reuse: an unchanged cut can keep the previous job's preview, so its
 * key sits under that job's prefix. Key -> media id, from the thread's latest finished job before this one.
 */
async function reusablePreviews(job: EditorJobRow): Promise<Map<string, string>> {
  const [prev] = await db
    .select({ manifest: editorJobs.manifest })
    .from(editorJobs)
    .where(
      and(
        eq(editorJobs.conversationId, job.conversationId),
        eq(editorJobs.workspaceId, job.workspaceId),
        // In a campaign, only the same plan item's earlier version.
        ...(job.campaignItemId ? [eq(editorJobs.campaignItemId, job.campaignItemId)] : []),
        inArray(editorJobs.status, ["done", "approved"]),
        isNotNull(editorJobs.manifest),
        lt(editorJobs.createdAt, job.createdAt),
      ),
    )
    .orderBy(desc(editorJobs.createdAt))
    .limit(1);
  const cuts = prev?.manifest?.cuts ?? [];
  if (cuts.length === 0) return new Map();
  // Only rows that still exist as previews of this very thread.
  const rows = await db
    .select({ id: mediaObjects.id, r2Key: mediaObjects.r2Key })
    .from(mediaObjects)
    .where(
      and(
        inArray(mediaObjects.id, cuts.flatMap((c) => [c.preview.mediaId, ...(c.music?.silent ? [c.music.silent.mediaId] : [])])),
        eq(mediaObjects.conversationId, job.conversationId),
        eq(mediaObjects.workspaceId, job.workspaceId),
        eq(mediaObjects.kind, "preview"),
        isNull(mediaObjects.deletedAt),
      ),
    );
  return new Map(rows.map((r) => [r.r2Key, r.id]));
}

interface Checked {
  /** Size of each new preview or silent copy (under this job's prefix). */
  sizes: Map<string, number>;
  /** Media id of each preview (or silent copy) reused from the previous job. */
  reused: Map<string, string>;
  /** Title of each track the cuts name (the platform's or this workspace's). */
  tracks: Map<string, string>;
  /** Each track brought in from Epidemic Sound, by its uploaded file's key. */
  newTracks: Map<string, WorkerNewTrack>;
}

/** Why the manifest cannot be accepted, or what to store when every key, clip and track checks out. */
async function check(job: EditorJobRow, manifest: WorkerManifest): Promise<{ error: string } | Checked> {
  // Every file the result points at: each cut's preview and, for a cut with music, its copy without.
  const keys = manifest.cuts.flatMap((c) => [c.preview.key, ...(c.music ? [c.music.silent.key] : [])]);
  if (new Set(keys).size !== keys.length) return { error: "Two cuts share one preview." };
  if (new Set(manifest.cuts.map((c) => c.id)).size !== manifest.cuts.length) return { error: "Two cuts share one id." };
  const scope = { workspaceId: job.workspaceId, conversationId: job.conversationId, jobId: job.id };
  const previous = keys.some((k) => !isJobPreviewKey(k, scope)) ? await reusablePreviews(job) : new Map<string, string>();
  if (!keys.every((k) => isJobPreviewKey(k, scope) || previous.has(k))) return { error: "A preview is outside this job's storage." };

  const named = [...new Set(manifest.cuts.flatMap((c) => c.edl.map((e) => e.mediaId.toLowerCase())))];
  if (named.length > 0) {
    // A clip of this thread, or a library clip the job was sent (a campaign's footage from the brand's
    // other chats), checked again here: same workspace and same brand as the job, never anyone else's.
    const sent = (job.clipIds ?? []).map((id) => id.toLowerCase());
    const ownThread = eq(mediaObjects.conversationId, job.conversationId);
    const sentLibrary = sent.length > 0 && job.brandId ? and(inArray(mediaObjects.id, sent), eq(mediaObjects.brandId, job.brandId)) : undefined;
    const found = await db
      .select({ id: mediaObjects.id })
      .from(mediaObjects)
      .where(
        and(
          inArray(mediaObjects.id, named),
          sentLibrary ? or(ownThread, sentLibrary) : ownThread,
          eq(mediaObjects.workspaceId, job.workspaceId),
          eq(mediaObjects.kind, "raw"),
          isNull(mediaObjects.deletedAt),
        ),
      );
    if (found.length !== named.length) return { error: "An edit names a clip that is not in this conversation." };
  }

  // Music only from this job's brand's library (or a pre-per-brand track of the platform or this workspace), never another brand's.
  const trackIds = [...new Set(manifest.cuts.flatMap((c) => (c.music?.trackId ? [c.music.trackId.toLowerCase()] : [])))];
  const usable = await usableTracks({ workspaceId: job.workspaceId, brandId: job.brandId }, trackIds);
  if (usable.size !== trackIds.length) return { error: "A cut names music that is not in this organization's library." };

  // A track from Epidemic Sound: its file must be an mp3 the worker uploaded under this job's own prefix.
  const newTracks = new Map<string, WorkerNewTrack>();
  for (const c of manifest.cuts) if (c.music?.newTrack) newTracks.set(c.music.newTrack.key, c.music.newTrack);
  if (newTracks.size > 0 && !job.brandId) return { error: "A cut brings in a track, but the job has no brand to keep it." };
  for (const key of newTracks.keys()) {
    if (!isJobPreviewKey(key, scope) || !key.toLowerCase().endsWith(".mp3") || keys.includes(key)) return { error: "A track is outside this job's storage." };
    const head = await headObject(key);
    if (!head || !Number.isFinite(head.size) || head.size <= 0) return { error: "A track was not uploaded." };
  }

  const sizes = new Map<string, number>();
  const reused = new Map<string, string>();
  for (const key of keys) {
    const head = await headObject(key); // a storage failure throws: the worker is told to try again
    if (!head || !Number.isFinite(head.size) || head.size <= 0) return { error: "A preview was not uploaded." };
    if (isJobPreviewKey(key, scope)) sizes.set(key, head.size);
    else reused.set(key, previous.get(key)!);
  }
  return { sizes, reused, tracks: new Map([...usable].map(([id, t]) => [id, t.title])), newTracks };
}

const replyText = (r: EditorCallback, hasCuts: boolean) => {
  const question = r.question?.trim();
  const reply = r.reply.trim() || (hasCuts || !question ? DEFAULT_REPLY : "");
  return [reply, question].filter(Boolean).join("\n\n");
};

/**
 * A result the worker accepted but this schema did not. Logs which fields failed (paths only, no
 * values) and, when the job is known, fails it now with the reason, so the thread is not left
 * "editing" until the 35-minute sweep.
 */
async function rejectShape(payload: unknown, issues: { path: PropertyKey[]; message: string }[]): Promise<CallbackOutcome> {
  const where = issues.slice(0, 5).map((i) => `${i.path.map(String).join(".") || "body"}: ${i.message}`).join("; ");
  console.error(`[editor callback] invalid result: ${where}`);
  const jobId = (payload as { jobId?: unknown } | null)?.jobId;
  const job = typeof jobId === "string" && UUID.test(jobId) ? await getJob(jobId.toLowerCase()) : null;
  if (job?.status === "running") await fail(job, `The editor's result was not in the expected shape (${where}).`, null);
  return { status: 400, body: { error: "invalid" } };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function applyEditorResult(payload: unknown): Promise<CallbackOutcome> {
  const parsed = callbackSchema.safeParse(payload);
  if (!parsed.success) return rejectShape(payload, parsed.error.issues);
  const r = parsed.data;
  const job = await getJob(r.jobId.toLowerCase());
  if (!job) return { status: 404, body: { error: "unknown_job" } };
  if (job.status !== "running") return { status: 200, body: { applied: false, reason: "already handled" } };

  // A question with no cuts (a revision that needs an answer first) is a finished job with nothing to approve.
  const questionOnly = r.ok && !r.manifest && Boolean(r.question?.trim());
  if (!r.ok || (!r.manifest && !questionOnly)) {
    const applied = await fail(job, r.error?.trim() || "The editor returned no cuts.", r.usage);
    return { status: 200, body: { applied } };
  }

  const checked: Checked | { error: string } = r.manifest ? await check(job, r.manifest) : { sizes: new Map(), reused: new Map(), tracks: new Map(), newTracks: new Map() };
  if ("error" in checked) {
    const applied = await fail(job, `Rejected result: ${checked.error}`, r.usage);
    return { status: 422, body: { error: "invalid_manifest", message: checked.error, applied } };
  }

  const [thread] = await db.select().from(conversations).where(and(eq(conversations.id, job.conversationId), eq(conversations.workspaceId, job.workspaceId))).limit(1);
  if (!thread) return { status: 404, body: { error: "unknown_job" } };
  const last = await lastInbound(thread.id);
  const body = replyText(r, Boolean(r.manifest));
  const newKeys = [...checked.sizes.keys()];

  try {
    await db.transaction(async (tx) => {
      const rows = newKeys.length === 0 ? [] : await tx
        .insert(mediaObjects)
        .values(
          newKeys.map((key) => ({
            workspaceId: job.workspaceId,
            brandId: job.brandId,
            conversationId: job.conversationId,
            kind: "preview" as const,
            r2Key: key,
            filename: key.slice(key.lastIndexOf("/") + 1),
            contentType: "video/mp4",
            sizeBytes: checked.sizes.get(key)!,
            status: "ready" as const,
            uploadedBy: thread.startedBy,
          })),
        )
        .returning({ id: mediaObjects.id, r2Key: mediaObjects.r2Key });
      const idOf = new Map([...checked.reused, ...rows.map((m) => [m.r2Key, m.id] as const)]);
      // Tracks from Epidemic Sound join the brand's library (one row per recording), then read like any other.
      const added = new Map<string, { id: string; title: string }>();
      for (const [key, t] of checked.newTracks) {
        added.set(key, await addEpidemicTrack(tx, { brandId: job.brandId!, workspaceId: job.workspaceId, key, recordingId: t.recordingId, title: t.title, seconds: t.seconds, bpm: t.bpm ?? null }));
      }
      const trackOf = (m: { trackId?: string; newTrack?: WorkerNewTrack }) =>
        m.newTrack ? added.get(m.newTrack.key)! : { id: m.trackId!.toLowerCase(), title: checked.tracks.get(m.trackId!.toLowerCase())! };
      const manifest: EditorManifest | null = r.manifest
        ? {
            cuts: r.manifest.cuts.map((c) => ({
              ...c,
              preview: { key: c.preview.key, mediaId: idOf.get(c.preview.key)! },
              music: c.music
                ? {
                    trackId: trackOf(c.music).id,
                    title: trackOf(c.music).title,
                    start: c.music.start,
                    silent: { key: c.music.silent.key, mediaId: idOf.get(c.music.silent.key)! },
                  }
                : null,
            })),
          }
        : null;
      const now = new Date();
      const [done] = await tx
        .update(editorJobs)
        .set({ status: "done", manifest, error: null, finishedAt: now, updatedAt: now, ...usageFields(r.usage) })
        .where(and(eq(editorJobs.id, job.id), eq(editorJobs.status, "running")))
        .returning({ id: editorJobs.id });
      if (!done) throw new AlreadyHandled();
      await addMessage({ conversationId: thread.id, direction: "out", channel: last.channel, body, editorJobId: job.id }, tx);
    });
  } catch (err) {
    // A duplicate callback racing this one loses on the job's status or on the unique preview keys.
    if (err instanceof AlreadyHandled || isUniqueViolation(err)) return { status: 200, body: { applied: false, reason: "already handled" } };
    throw err;
  }

  if (last.channel === "sms" && r.manifest?.cuts.length) {
    // The cut is ready: what it is, then exactly what to do next.
    const text =
      `${thread.title ? `[${thread.title}] ` : ""}${body}\n\n` +
      `Watch, download or approve it: ${watchLink(thread.id)}\n` +
      `Or reply YES to approve, or tell me what to change.`;
    await textMember(last.authorUserId ?? thread.startedBy, text, thread.brandId);
  } else if (last.channel === "sms") {
    await textMember(last.authorUserId ?? thread.startedBy, `${thread.title ? `[${thread.title}] ` : ""}${body}`, thread.brandId);
  }
  return { status: 200, body: { applied: true, cuts: r.manifest?.cuts.length ?? 0 } };
}
