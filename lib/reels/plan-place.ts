/**
 * A plan's placement in the words the connector uses (grid, reels, trial, trial-auto, story) and the shape it shows a
 * plan in (set_cut_plans, fill_plan, list_cuts). Pure.
 */
import type { CutPlan } from "./plan";
import type { ReelMode } from "./placement";

export const PLACES = ["grid", "reels", "trial", "trial-auto", "story"] as const;
export type Place = (typeof PLACES)[number];

/** Where a plan puts a cut, in the words people use, and the placement the app stores. */
export const PLACE_MODE: Record<Place, ReelMode> = { grid: "normal", reels: "reels-only", trial: "trial-manual", "trial-auto": "trial-auto", story: "story" };
export const placeOf = (mode: ReelMode): Place => (Object.keys(PLACE_MODE) as Place[]).find((p) => PLACE_MODE[p] === mode) ?? "reels";

export interface ShownPlan {
  date: string;
  time: string;
  place: Place;
  collaborators: string[];
  user_tags: string[];
  note?: string;
}

/** The plan as the tools show it. `time` is the brand's local wall-clock time. */
export const shownPlan = (p: CutPlan): ShownPlan => ({
  date: p.date,
  time: p.time,
  place: placeOf(p.mode),
  collaborators: p.collaborators,
  user_tags: p.userTags ?? [],
  ...(p.note ? { note: p.note } : {}),
});
