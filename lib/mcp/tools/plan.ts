/**
 * The posting-plan tools: pencil a date, time and place onto cuts in Final review (the Plan tab of Final review in the
 * app), one by one (set_cut_plans) or by laying a batch over the calendar (fill_plan). Neither schedules or publishes
 * anything: a person checks the plan on the Plan tab and presses Schedule all, or, when Posting is on, asks Claude to
 * schedule it (schedule_cuts, ./posting.ts). Brand-scoped, behind the `reels` switch.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { AccessError } from "@/lib/auth/workspace";
import { db, schema } from "@/lib/db";
import { checkPlan, type CutPlan } from "@/lib/reels/plan";
import { fillPlan, type FillCut } from "@/lib/reels/plan-fill";
import { planProblems, plannedCuts, unplannedCuts, type PlanCut, type Planned } from "@/lib/reels/plan-layout";
import { PLACE_MODE, PLACES, placeOf, shownPlan, type Place, type ShownPlan } from "@/lib/reels/plan-place";
import { isPictureStory, STORY_FRAME } from "@/lib/reels/slide-frame";
import { effectiveStage, postStates, updateUploadedCut } from "@/lib/reels/stores/cloud";
import { applyPlan } from "@/lib/reels/stores/review";
import { isPictureKind, type CutScope, type PieceKind } from "@/lib/reels/stores/types";
import { defineTool } from "../registry";
import type { ToolContext } from "../run-tool";
import { access } from "./reels";

const UUID = z.string().uuid("That id is not valid. Use the cut_ref list_cuts returned.");

export const NEXT = "Nothing is scheduled. The person checks the plan on the Plan tab of Final review and presses Schedule all (or, when Posting is on, asks you to use schedule_cuts).";

export interface PlanRowInput {
  cut_ref: string;
  clear?: boolean;
  date?: string;
  time?: string;
  place?: Place;
  collaborators?: string[];
  user_tags?: string[];
  note?: string;
}

/** The plan one row asks for (checked like the Plan page's own save), or the problem in plain words. Pure. */
export function planFromInput(row: PlanRowInput, kind: PieceKind | undefined, story = false): { ok: true; plan: CutPlan } | { ok: false; problem: string } {
  if (!row.date || !row.time || !row.place) return { ok: false, problem: "Give date, time and place, or clear: true to remove the plan." };
  return checkPlan(
    { date: row.date, time: row.time, mode: PLACE_MODE[row.place], collaborators: row.collaborators ?? [], ...(row.user_tags ? { userTags: row.user_tags } : {}), ...(row.note?.trim() ? { note: row.note } : {}) },
    isPictureKind(kind),
    story,
  );
}

/** What Schedule all would skip a planned cut for (no caption, needs a cover, a trial with collaborators, a past date). Pure. */
export function blockersOf(cut: Planned, now: Date = new Date()): string[] {
  return planProblems(cut, [], now).filter((p) => p.blocker).map((p) => p.text);
}

type Candidate = PlanCut & FillCut & { title: string };

/** The brand's cuts that are in Final review right now, oldest first, as the plan code reads them. */
async function finalReviewCuts(scope: CutScope, only?: readonly string[]): Promise<Candidate[]> {
  const rows = await db
    .select()
    .from(schema.reelCuts)
    .where(and(eq(schema.reelCuts.brandId, scope.brandId), eq(schema.reelCuts.workspaceId, scope.workspaceId), eq(schema.reelCuts.status, "ready"), ...(only ? [inArray(schema.reelCuts.id, [...only])] : [])))
    .orderBy(asc(schema.reelCuts.createdAt));
  const states = await postStates(scope.brandId, rows.map((r) => r.cut.postId ?? ""));
  return rows
    .filter((r) => effectiveStage(r.cut, states) === "final_review")
    .map((r) => ({
      ref: r.id,
      title: r.cut.title,
      kind: r.cut.kind ?? "video",
      caption: r.cut.caption ?? "",
      coverAt: r.cut.coverAt ?? undefined,
      coverAssetId: r.cut.coverAssetId,
      stage: "final_review" as const,
      // Only a photo Story needs its frame here: it is planned as a Story, never a grid or feed post.
      ...(isPictureStory(r.cut) ? { slideSize: { ...STORY_FRAME } } : {}),
      collaborators: r.cut.collaborators ?? [],
      ...(r.cut.userTags?.length ? { userTags: r.cut.userTags } : {}),
      ...(r.cut.plan ? { plan: r.cut.plan } : {}),
    }));
}

const scopeOf = (ctx: ToolContext): CutScope => {
  const who = access(ctx);
  return { workspaceId: who.workspaceId, brandId: who.brandId, slug: ctx.brand!.slug };
};

/** Saves (or with null removes) one cut's plan. Returns the cut as saved; throws the app's own sentence when refused. */
async function save(scope: CutScope, ref: string, plan: CutPlan | null) {
  try {
    return await updateUploadedCut(scope, ref, (c) => applyPlan(c, plan));
  } catch (err) {
    if (err instanceof AccessError) throw err;
    throw new Error((err as Error).message === "cut not found" ? "That cut is not in this brand's review." : (err as Error).message);
  }
}

const rowSchema = z.object({
  cut_ref: UUID,
  clear: z.boolean().optional().describe("true removes the cut's plan; then leave the rest out."),
  date: z.string().optional().describe("YYYY-MM-DD."),
  time: z.string().optional().describe("HH:MM, 24-hour, the brand's local wall-clock time (the same time the Plan page shows)."),
  place: z.enum(PLACES).optional().describe("grid (a Reel on the profile grid, or a picture post), reels (Reels tab only), trial (trial Reel, shown to non-followers only), trial-auto (trial that graduates by itself) or story. A carousel or picture post is always grid, except a photo Story (uploaded with shape story), which is always story."),
  collaborators: z.array(z.string().max(60)).max(20).optional().describe("Instagram usernames to invite as collaborators: at most 3, none on a trial Reel or a Story."),
  user_tags: z.array(z.string().max(60)).max(40).optional().describe("Instagram usernames to tag in the post (on a Story: to mention; public accounts only)."),
  note: z.string().max(500).optional().describe("A note for the person, shown on the Plan tab."),
});

export const setCutPlans = defineTool({
  name: "set_cut_plans",
  title: "Plan cuts",
  description:
    "Pencils a date, time and place onto cuts in Final review, up to 100 at once (the Plan tab of Final review). Each row: cut_ref, date, time, place " +
    "(grid, reels, trial, trial-auto or story) and optionally collaborators, user_tags and note; or cut_ref with clear: true to remove a plan. A photo Story is planned as story. A Story takes no collaborators; its user_tags are people mentioned. " +
    "The cut must be this brand's and in Final review. Rows are independent: a bad one is reported and the rest are saved. " +
    "Returns each cut's plan and what Schedule all would skip it for (no caption, needs a cover, a past date). It never schedules or publishes anything: " +
    "the person checks the Plan tab and presses Schedule all, or, when Posting is on, schedule_cuts with use_plan. To lay many unplanned cuts over the calendar, use fill_plan.",
  feature: "reels",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: { rows: z.array(rowSchema).min(1).max(100).describe("One entry per cut.") },
  handler: async (args, ctx) => {
    const scope = scopeOf(ctx);
    const cuts = new Map((await finalReviewCuts(scope, args.rows.map((r) => r.cut_ref))).map((c) => [c.ref, c]));
    const seen = new Set<string>();
    const results: Array<{ cut_ref: string; title: string | null; ok: boolean; plan?: ShownPlan | null; blockers?: string[]; problem?: string }> = [];
    for (const row of args.rows) {
      const cut = cuts.get(row.cut_ref);
      const fail = (problem: string) => results.push({ cut_ref: row.cut_ref, title: cut?.title ?? null, ok: false, problem });
      if (seen.has(row.cut_ref)) { fail("The same cut is in the list twice. The first row was used."); continue; }
      seen.add(row.cut_ref);
      if (!cut) { fail("That cut is not in Final review for this brand."); continue; }
      const wanted = row.clear ? ({ ok: true, plan: null } as const) : planFromInput(row, cut.kind, isPictureStory(cut));
      if (!wanted.ok) { fail(wanted.problem); continue; }
      try {
        const saved = await save(scope, row.cut_ref, wanted.plan);
        const plan = saved.plan ?? null;
        results.push({ cut_ref: row.cut_ref, title: cut.title, ok: true, plan: plan ? shownPlan(plan) : null, ...(plan ? { blockers: blockersOf({ ...cut, plan }) } : {}) });
      } catch (err) {
        fail((err as Error).message);
      }
    }
    const ok = results.filter((r) => r.ok).length;
    return { results, counts: { saved: ok, failed: results.length - ok }, next: NEXT };
  },
});

export const fillPlanTool = defineTool({
  name: "fill_plan",
  title: "Fill the plan",
  description:
    "Lays unplanned cuts in Final review over the calendar from start_date: feed_per_day feed posts (1 to 3, default 1) and trial_per_day trial Reels (0 to 3, default 0) a day, " +
    "in the order given (default: every unplanned cut, oldest first), around what is already planned. Pictures and carousels are never trials. A photo Story takes no slot and is left out: plan it with set_cut_plans. " +
    "Same placing as the app's \"Plan these\" button. dry_run: true only shows where each would go. Returns what was placed, what was left out and why, and what Schedule all would skip. " +
    "It never schedules or publishes anything: the person checks the Plan tab and presses Schedule all, or, when Posting is on, schedule_cuts with use_plan.",
  feature: "reels",
  mode: "write",
  minRole: "editor",
  brandScoped: true,
  input: {
    start_date: z.string().describe("The first day to fill, YYYY-MM-DD."),
    feed_per_day: z.number().int().min(1).max(3).optional().describe("Feed posts a day (default 1)."),
    trial_per_day: z.number().int().min(0).max(3).optional().describe("Trial Reels a day (default 0)."),
    cut_refs: z.array(UUID).min(1).max(200).optional().describe("Only these cuts, in this order. Default: every unplanned cut in Final review."),
    dry_run: z.boolean().optional().describe("true: change nothing, only show the layout."),
  },
  handler: async (args, ctx) => {
    const scope = scopeOf(ctx);
    const all = await finalReviewCuts(scope);
    const byRef = new Map(all.map((c) => [c.ref, c]));
    const open = unplannedCuts(all) as Candidate[];
    const leftOut: Array<{ cut_ref: string; title: string | null; reason: string }> = [];
    let queue = open;
    if (args.cut_refs) {
      const openRefs = new Set(open.map((c) => c.ref));
      queue = [];
      for (const ref of [...new Set(args.cut_refs)]) {
        if (openRefs.has(ref)) queue.push(byRef.get(ref)!);
        else leftOut.push({ cut_ref: ref, title: byRef.get(ref)?.title ?? null, reason: byRef.has(ref) ? "It already has a plan. Use set_cut_plans to change it." : "It is not in Final review for this brand." });
      }
    }
    const filled = fillPlan(queue, plannedCuts(all), { start: args.start_date, feedPerDay: args.feed_per_day ?? 1, trialPerDay: args.trial_per_day ?? 0 });
    if (!filled.ok) throw new AccessError(403, filled.problem);
    for (const l of filled.left) leftOut.push({ cut_ref: l.ref, title: byRef.get(l.ref)?.title ?? null, reason: l.reason });

    const now = new Date();
    const placed: Array<{ cut_ref: string; title: string; date: string; time: string; place: Place; saved: boolean; blockers: string[]; problem?: string }> = [];
    for (const p of filled.placed) {
      const cut = byRef.get(p.ref)!;
      let saved = false;
      let problem: string | undefined;
      if (!args.dry_run) {
        try { await save(scope, p.ref, p.plan); saved = true; } catch (err) { problem = (err as Error).message; }
      }
      placed.push({ cut_ref: p.ref, title: cut.title, date: p.plan.date, time: p.plan.time, place: placeOf(p.plan.mode), saved, blockers: blockersOf({ ...cut, plan: p.plan }, now), ...(problem ? { problem } : {}) });
    }
    const failed = placed.filter((p) => p.problem).length;
    return {
      dry_run: Boolean(args.dry_run),
      placed,
      left_out: leftOut,
      counts: { placed: placed.length, saved: placed.filter((p) => p.saved).length, failed, left_out: leftOut.length, ...(filled.first ? { first_day: filled.first, last_day: filled.last } : {}) },
      next: args.dry_run ? `Nothing was saved or scheduled. Run fill_plan again without dry_run to save these plans. ${NEXT}` : NEXT,
    };
  },
});

export const planTools = [setCutPlans, fillPlanTool];
export { PLACES, PLACE_MODE, placeOf, shownPlan };
