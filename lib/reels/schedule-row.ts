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
import { type ReelMode, scheduleCut } from "./schedule";
import { CloudScheduleError, scheduleUploadedCut } from "./schedule-cloud";
import { getUploadedRow, updateUploadedCut } from "./stores/cloud";
import { capabilityOf, localFile } from "./stores/local-files";
import { NEEDS_LOCAL } from "./stores/review";
import type { CutScope, ReelCutView } from "./stores/types";

export interface ApproveInput {
  caption: string;
  when: Date;
  mode: ReelMode;
  coverAt: number;
  hook?: string;
}

export interface Approved {
  cut: ReelCutView;
  /** True when the approval waits for the editor to change the opening text. */
  pendingText?: boolean;
}

export async function approveCut(scope: CutScope, ref: string, input: ApproveInput, admin: boolean): Promise<Approved> {
  const row = await getUploadedRow(scope, ref);
  if (!row) throw new Error("cut not found");
  const cap = await capabilityOf(row, admin);
  const hook = (input.hook ?? "").trim();
  const caption = input.caption.trim();
  const when = input.when.toISOString();

  if (hook !== (row.cut.hookBurned ?? "")) {
    if (!cap.local) throw new CloudScheduleError(NEEDS_LOCAL.hook);
    if (input.when.getTime() < Date.now() + 60_000) throw new Error("the scheduled time is in the past");
    const cut = await updateUploadedCut(scope, ref, (c) => {
      if (c.stage !== "final_review" || !c.final) throw new Error("this cut is not ready for final approval");
      c.hook = hook;
      c.caption = caption;
      c.approval = { when, mode: input.mode, coverAt: input.coverAt };
      c.coverAt = input.coverAt;
      c.note = `Approved for ${input.when.toLocaleString()}. ${hook ? `Add opening text: "${hook}"` : "Remove the opening text"}, then schedule it.`;
      c.changesRequested = true;
      c.stage = "editing";
    }, admin);
    return { cut, pendingText: true };
  }

  if (!cap.local || !row.cut.local?.final) {
    return { cut: await scheduleUploadedCut(scope, ref, { caption, when: input.when, mode: input.mode, coverAt: input.coverAt, hook }) };
  }

  if (row.cut.stage !== "final_review") throw new Error("this cut is not ready for final approval");
  const done = await scheduleCut({
    brandSlug: scope.slug,
    workspaceId: scope.workspaceId,
    video: localFile(row.job, row.cut.local, "final"),
    caption,
    when: input.when,
    mode: input.mode,
    coverAt: input.coverAt,
    title: `${row.job} · ${row.cut.title}`,
    job: row.job,
    cutId: row.cutId,
    edl: row.cut.local.edl,
  });
  const cut = await updateUploadedCut(scope, ref, (c) => {
    c.stage = "scheduled";
    c.caption = caption;
    c.scheduledFor = done.when.toISOString();
    c.postId = done.postId;
    c.coverAt = input.coverAt;
    c.trial = input.mode === "normal" ? null : input.mode === "trial-auto" ? "auto" : "manual";
  }, admin);
  return { cut };
}
