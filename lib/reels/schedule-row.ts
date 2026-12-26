/**
 * Final approval of a cut in review, one set of rules for every row:
 *
 *   - Opening text the reviewer changed (not the text on the video): needs the cut's local files. The approval
 *     is kept on the row and the cut goes to the editor, who changes the text and schedules with exactly
 *     these details.
 *   - Local files here with a finished file: lib/reels/schedule.ts (hosts the local file, files it in the
 *     library with its clips' tags, then the post), and the row moves to `scheduled`.
 *   - Otherwise: from the cloud file (lib/reels/schedule-cloud.ts).
 *
 * Access to the row's brand was checked by the caller; `admin` is whether it passes `requireLocalReels()`.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { TikTokPostOptions } from "@/lib/publishing/tiktok-options";
import { checkUserTags } from "@/lib/publishing/user-tags";
import { collaboratorsFor, cutFieldsFor, modeProblem, setCutUserTags } from "./placement";
import { type ReelMode, scheduleCut } from "./schedule";
import { CloudScheduleError, scheduleUploadedCut } from "./schedule-cloud";
import { getUploadedRow, updateUploadedCut, type ReelCutRow } from "./stores/cloud";
import { capabilityOf, localFile } from "./stores/local-files";
import { NEEDS_LOCAL } from "./stores/review";
import { isPictureKind, type CutScope, type ReelCutView } from "./stores/types";

export interface ApproveInput {
  caption: string;
  when: Date;
  /** Required for a video (approveCut refuses without them); a picture piece takes only caption and time. */
  mode?: ReelMode;
  coverAt?: number;
  hook?: string;
  /** Instagram usernames to invite as collaborators (up to 3); a picture piece can have them too, a Story cannot. */
  collaborators?: string[];
  /** Instagram usernames tagged in the post (up to 20); on a Story they are mentioned. */
  userTags?: string[];
  /** Post to TikTok instead of Instagram, with these choices (./schedule-tiktok.ts). */
  tiktok?: TikTokPostOptions;
}

export interface Approved {
  cut: ReelCutView;
  /** True when the approval waits for the editor to change the opening text. */
  pendingText?: boolean;
}

export async function approveCut(scope: CutScope, ref: string, input: ApproveInput, admin: boolean): Promise<Approved> {
  const row = await getUploadedRow(scope, ref);
  if (!row) throw new Error("cut not found");
  // TikTok always takes the cloud file, and only with the opening text already on it.
  if (input.tiktok) return { cut: await scheduleUploadedCut(scope, ref, input) };
  // A picture piece has no opening text, cover or trial mode and no local file: it always schedules from the cloud. Its
  // shape says where it goes (grid, or Story, which needs no caption); a mode that disagrees is refused there.
  if (isPictureKind(row.cut.kind)) return { cut: await scheduleUploadedCut(scope, ref, { caption: input.caption.trim(), when: input.when, mode: input.mode, collaborators: input.collaborators, userTags: input.userTags }) };
  const { mode, coverAt } = input;
  // A Story has no cover frame; every other video needs one, unless a library photo is its cover (lib/reels/cover-photo.ts).
  if (mode === undefined || (coverAt === undefined && mode !== "story" && !row.cut.coverAssetId)) throw new Error("invalid request");
  // Refuse a Story that cannot be one before anything else happens (the length is on the row; the size is checked where the file is read).
  const tooLong = modeProblem(mode, { seconds: row.cut.seconds });
  if (tooLong) throw new CloudScheduleError(tooLong);
  const collabs = collaboratorsFor(mode, input.collaborators);
  if (!collabs.ok) throw new CloudScheduleError(collabs.problem);
  const tags = checkUserTags(input.userTags);
  if (!tags.ok) throw new CloudScheduleError(tags.problem);
  const cap = await capabilityOf(row, admin);
  const hook = (input.hook ?? "").trim();
  const caption = input.caption.trim();
  if (!caption && mode !== "story") throw new CloudScheduleError("caption is empty");
  const when = input.when.toISOString();

  if (hook !== (row.cut.hookBurned ?? "")) {
    if (!cap.local) throw new CloudScheduleError(NEEDS_LOCAL.hook);
    if (input.when.getTime() < Date.now() + 60_000) throw new Error("the scheduled time is in the past");
    const cut = await updateUploadedCut(scope, ref, (c) => {
      if (c.stage !== "final_review" || !c.final) throw new Error("this cut is not ready for final approval");
      c.hook = hook;
      c.caption = caption;
      c.approval = { when, mode, coverAt, ...(collabs.names.length > 0 ? { collaborators: collabs.names } : {}), ...(tags.names.length > 0 ? { userTags: tags.names } : {}) };
      c.coverAt = coverAt;
      c.note = `Approved for ${input.when.toLocaleString()}. ${hook ? `Add opening text: "${hook}"` : "Remove the opening text"}, then schedule it.`;
      c.changesRequested = true;
      c.stage = "editing";
    }, admin);
    return { cut, pendingText: true };
  }

  if (!cap.local || !row.cut.local?.final) {
    return { cut: await scheduleUploadedCut(scope, ref, { caption, when: input.when, mode, coverAt, hook, collaborators: collabs.names, userTags: tags.names }) };
  }

  if (row.cut.stage !== "final_review") throw new Error("this cut is not ready for final approval");
  const done = await scheduleCut({
    brandSlug: scope.slug,
    workspaceId: scope.workspaceId,
    video: localFile(row.job, row.cut.local, "final"),
    caption,
    when: input.when,
    mode,
    collaborators: collabs.names,
    userTags: tags.names,
    coverAt,
    coverAssetId: row.cut.coverAssetId,
    title: `${row.job} · ${row.cut.title}`,
    job: row.job,
    cutId: row.cutId,
    edl: row.cut.local.edl,
  });
  return { cut: await recordScheduled(scope, ref, { postId: done.postId, when: done.when, caption, coverAt, mode, collaborators: collabs.names, userTags: tags.names }, admin) };
}

export interface ScheduledDetails {
  postId: string;
  when: Date;
  caption: string;
  coverAt?: number;
  mode: ReelMode;
  collaborators?: string[];
  userTags?: string[];
}

/**
 * Records on the row that the cut is on the calendar. Used after lib/reels/schedule.ts made the post: by the
 * final approval above, and by scripts/schedule-cut.ts (`--job --cut`) when the editor schedules an approval
 * that waited for new opening text, in which case the approval's note is done and is cleared.
 */
export async function recordScheduled(scope: CutScope, ref: string, done: ScheduledDetails, admin = false): Promise<ReelCutView> {
  return updateUploadedCut(scope, ref, (c) => {
    if (c.approval && c.changesRequested) {
      c.changesRequested = false;
      c.note = "";
      delete c.clipNotes;
    }
    c.stage = "scheduled";
    delete c.choicesSavedAt;
    delete c.plan;
    c.caption = done.caption.trim();
    c.scheduledFor = done.when.toISOString();
    c.postId = done.postId;
    if (done.coverAt !== undefined) c.coverAt = done.coverAt;
    Object.assign(c, cutFieldsFor(done.mode, done.collaborators ?? []));
    setCutUserTags(c, done.userTags ?? []);
    // The posts recorded here are Instagram's.
    delete c.platform;
  }, admin);
}

/** A cut's row by brand slug, job and cut id (for scripts that name a cut the way review.json does); null when there is none. */
export async function rowByName(brandSlug: string, job: string, cutId: string): Promise<{ scope: CutScope; row: ReelCutRow } | null> {
  const rows = await db
    .select({ row: schema.reelCuts, workspaceId: schema.brands.workspaceId })
    .from(schema.reelCuts)
    .innerJoin(schema.brands, eq(schema.brands.id, schema.reelCuts.brandId))
    .where(and(eq(schema.brands.slug, brandSlug), eq(schema.reelCuts.job, job), eq(schema.reelCuts.cutId, cutId), eq(schema.reelCuts.status, "ready")))
    .limit(2);
  if (rows.length > 1) throw new Error(`more than one brand "${brandSlug}" has a cut ${job}/${cutId}`);
  const [found] = rows;
  return found ? { scope: { workspaceId: found.workspaceId, brandId: found.row.brandId, slug: brandSlug }, row: found.row } : null;
}
