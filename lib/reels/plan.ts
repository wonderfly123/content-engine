/**
 * A posting plan: a date, time and placement pencilled onto a cut in Final review before it is scheduled. Many cuts
 * are planned at once on the Plan page (/instagram/plan), looked at as a whole, then scheduled with one button through
 * the same route Final review uses. The plan lives on the cut's own record (`reel_cuts.cut.plan`); scheduling a cut
 * drops it.
 *
 * Safe for the browser: no server imports.
 */
import { z } from "zod";
import { checkUserTags } from "@/lib/publishing/user-tags";
import { collaboratorsFor, REEL_MODES, type ReelMode } from "./placement";
import { STORY_ONLY } from "./slide-frame";

export const PLAN_SEASONS = ["xmas", "fall", "winter", "ever"] as const;
export type PlanSeason = (typeof PLAN_SEASONS)[number];

export const SEASON_LABELS: Record<PlanSeason, string> = { xmas: "Christmas", fall: "Fall throwback", winter: "Winter", ever: "Evergreen" };

export const MAX_PLAN_NOTE = 500;

/** A cut's plan as stored. `mode` is "normal" for a carousel or picture post (they always land on the grid). */
export interface CutPlan {
  date: string;
  time: string;
  mode: ReelMode;
  collaborators: string[];
  /** People tagged in the post ("Tag people"; mentioned, on a Story); left out when nobody is. */
  userTags?: string[];
  season?: PlanSeason;
  note?: string;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A real calendar day written YYYY-MM-DD (2026-02-30 is not). */
export function isPlanDate(s: string): boolean {
  if (!DATE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export const isPlanTime = (s: string): boolean => TIME.test(s);

/** What a request may send as a plan (the route's boundary check); `checkPlan` then applies the rules. */
export const planInputSchema = z
  .object({
    date: z.string().refine(isPlanDate, "date must be YYYY-MM-DD"),
    time: z.string().refine(isPlanTime, "time must be HH:MM"),
    mode: z.enum(REEL_MODES),
    collaborators: z.array(z.string().max(60)).max(20).default([]),
    userTags: z.array(z.string().max(60)).max(40).optional(),
    season: z.enum(PLAN_SEASONS).optional(),
    note: z.string().max(MAX_PLAN_NOTE).optional(),
  })
  .strict();
export type PlanInput = z.input<typeof planInputSchema>;

export const isTrialMode = (mode: ReelMode): boolean => mode === "trial-manual" || mode === "trial-auto";

/**
 * The plan to store, or the problem in plain words. A picture piece is always a grid post ("normal"), except a photo
 * Story (`story`), which is always "story". Collaborators
 * are cleaned and checked like Final review's (up to 3); a trial Reel or a Story takes none. People tagged are allowed
 * everywhere.
 */
export function checkPlan(input: unknown, picture: boolean, story = false): { ok: true; plan: CutPlan } | { ok: false; problem: string } {
  const parsed = planInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, problem: parsed.error.issues[0]?.message ?? "invalid plan" };
  const p = parsed.data;
  if (story && p.mode !== "story") return { ok: false, problem: STORY_ONLY };
  if (picture && !story && p.mode !== "normal") return { ok: false, problem: "A carousel or picture post always goes on the grid." };
  const collabs = collaboratorsFor(picture && !story ? undefined : p.mode, p.collaborators);
  if (!collabs.ok) return { ok: false, problem: collabs.problem };
  if (isTrialMode(p.mode) && collabs.names.length > 0) return { ok: false, problem: "A trial Reel can't have collaborators in the plan. Take them off or pick another place." };
  const tags = checkUserTags(p.userTags);
  if (!tags.ok) return { ok: false, problem: tags.problem };
  const note = p.note?.trim();
  return {
    ok: true,
    plan: { date: p.date, time: p.time, mode: p.mode, collaborators: collabs.names, ...(tags.names.length > 0 ? { userTags: tags.names } : {}), ...(p.season ? { season: p.season } : {}), ...(note ? { note } : {}) },
  };
}

/** The plan's moment in the viewer's local time (what Final review's date-time field means too). */
export const planInstant = (plan: Pick<CutPlan, "date" | "time">): Date => new Date(`${plan.date}T${plan.time}:00`);

/** "Where it goes" in Final review: one of four choices, the trial one with a sub-choice. */
export type FinalWhere = "normal" | "reels-only" | "trial-manual" | "story";

/**
 * What Final review starts with. A planned cut starts from its plan: where it goes, the collaborators (as a chosen
 * list) and the date and time. Without a plan: the choices saved with "Save for later" if any, else a trial Reel, with
 * the cut's own collaborators and tomorrow at 9:00 (`fallbackWhen`, local "YYYY-MM-DDTHH:MM").
 */
export function finalReviewStart(
  cut: { plan?: CutPlan; placement?: "reels-only" | "story" | null; trial?: "manual" | "auto" | null; choicesSavedAt?: string; collaborators?: string[] | null; userTags?: string[] | null },
  fallbackWhen: string,
): { where: FinalWhere; autoGraduate: boolean; collaborators: string[] | null | undefined; userTags: string[] | undefined; when: string } {
  const p = cut.plan;
  if (p) {
    return { where: p.mode === "trial-auto" ? "trial-manual" : p.mode, autoGraduate: p.mode === "trial-auto", collaborators: [...p.collaborators], userTags: [...(p.userTags ?? [])], when: `${p.date}T${p.time}` };
  }
  const where: FinalWhere = cut.placement === "story" ? "story" : cut.placement === "reels-only" ? "reels-only" : cut.trial ? "trial-manual" : cut.choicesSavedAt ? "normal" : "trial-manual";
  return { where, autoGraduate: cut.trial === "auto", collaborators: cut.collaborators, userTags: cut.userTags ? [...cut.userTags] : undefined, when: fallbackWhen };
}
