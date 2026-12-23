/**
 * "Schedule all" on the Plan page: which planned cuts go, which are skipped and why, and what each sends to
 * /api/reels/schedule (the same body Final review's Approve and schedule sends). Pure and safe for the browser.
 */
import { planInstant } from "./plan";
import { hasBlocker, isPictureCut, planProblems, type Planned, type PlanProblem } from "./plan-layout";
import { isPictureStory } from "./slide-frame";
import type { ReelCutView } from "./stores/types";

export type ScheduleCut = Planned<Pick<ReelCutView, "ref" | "title" | "kind" | "caption" | "coverAt" | "coverAssetId" | "stage" | "hookBurned"> & { slideSize?: ReelCutView["slideSize"] }>;

/** The schedule request for one planned cut. The opening text is what is already on the video, so nothing waits on the editor. */
export function scheduleBody(cut: ScheduleCut): Record<string, unknown> {
  const when = planInstant(cut.plan).toISOString();
  const caption = (cut.caption ?? "").trim();
  const tags = cut.plan.userTags?.length ? { userTags: cut.plan.userTags } : {};
  const people = { ...(cut.plan.collaborators.length > 0 ? { collaborators: cut.plan.collaborators } : {}), ...tags };
  // A Story takes mentions but no collaborators.
  if (isPictureStory(cut)) return { ref: cut.ref, caption: "", when, mode: "story", ...tags };
  if (isPictureCut(cut)) return { ref: cut.ref, caption, when, ...people };
  if (cut.plan.mode === "story") return { ref: cut.ref, caption: "", when, mode: "story", ...tags, hook: cut.hookBurned ?? "" };
  return { ref: cut.ref, caption, when, mode: cut.plan.mode, coverAt: cut.coverAt, ...people, hook: cut.hookBurned ?? "" };
}

export interface ScheduleSummary<T extends ScheduleCut> {
  /** What will be scheduled, soonest first. */
  ready: T[];
  /** Left out, each with its blocking problems. */
  skipped: { cut: T; problems: PlanProblem[] }[];
  /** Going ahead with a warning (two feed posts on one day). */
  warned: { cut: T; problems: PlanProblem[] }[];
  /** The first and last planned day of what will be scheduled, or null when nothing is. */
  range: { first: string; last: string } | null;
}

export function scheduleSummary<T extends ScheduleCut>(cuts: readonly T[], now: Date = new Date()): ScheduleSummary<T> {
  const out: ScheduleSummary<T> = { ready: [], skipped: [], warned: [], range: null };
  for (const cut of cuts) {
    const problems = planProblems(cut, cuts, now);
    if (hasBlocker(problems)) out.skipped.push({ cut, problems: problems.filter((p) => p.blocker) });
    else {
      out.ready.push(cut);
      if (problems.length) out.warned.push({ cut, problems });
    }
  }
  out.ready.sort((a, b) => planInstant(a.plan).getTime() - planInstant(b.plan).getTime());
  if (out.ready.length) out.range = { first: out.ready[0]!.plan.date, last: out.ready[out.ready.length - 1]!.plan.date };
  return out;
}
