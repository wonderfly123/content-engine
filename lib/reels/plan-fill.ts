/**
 * Bulk planning: lays a queue of unplanned Final review cuts over the calendar, a set number of feed posts and trial
 * Reels a day, around what is already planned. Used by the "Plan these" dialog on the Plan page and by the
 * connector's fill_plan tool, so both place cuts the same way. Pure and safe for the browser.
 */
import { isPlanDate, planInstant, type CutPlan } from "./plan";
import { feedTime, isFeedPost, isPictureCut, laneOf, newPlan, addDays, type Lane, type Planned } from "./plan-layout";
import { isPictureStory } from "./slide-frame";
import type { ReelCutView } from "./stores/types";

export interface FillOpts {
  /** The first day to fill, YYYY-MM-DD. */
  start: string;
  /** Feed posts a day, 1 to 3. */
  feedPerDay: number;
  /** Trial Reels a day, 0 to 3. */
  trialPerDay: number;
}

/** What a cut needs to be placed: its kind (a picture post cannot be a trial) and the people chosen in Final review. */
export type FillCut = Pick<ReelCutView, "ref" | "kind" | "collaborators"> & { userTags?: string[]; slideSize?: ReelCutView["slideSize"] };

export interface FillPlaced {
  ref: string;
  plan: CutPlan;
}
export interface FillLeft {
  ref: string;
  reason: string;
}
export interface FillResult {
  ok: true;
  placed: FillPlaced[];
  /** Cuts that got no slot, with the reason. */
  left: FillLeft[];
  /** The first and last day a cut was placed on; null when nothing was placed. */
  first: string | null;
  last: string | null;
}

/** The times of a day's 1st, 2nd and 3rd post in each lane. The first feed time depends on the weekday (see feedTime). */
const FEED_TIMES = (date: string): string[] => [feedTime(date), "14:00", "19:00"];
const TRIAL_TIMES = ["17:00", "20:00", "12:30"];

/** How far past `start` it looks for room (two years); a calendar fuller than that leaves the rest out. */
const MAX_DAYS = 730;

const intIn = (n: number, lo: number, hi: number): boolean => Number.isInteger(n) && n >= lo && n <= hi;

/**
 * Places `cuts` (unplanned Final review cuts, in the order given) from `opts.start` on. Each day has `feedPerDay` feed
 * slots and `trialPerDay` trial slots; posts already planned on a day use up its slots, so the gaps are filled and a
 * day never goes over. A day's feed slots fill first, then its trial slots; a trial slot takes the next video in the
 * queue (a carousel or picture post waits for a feed slot). A slot less than a minute ahead of `now` is skipped. A photo
 * Story is not a feed post or a trial, so it takes no slot: it is left out, to be given a day by hand.
 */
export function fillPlan(
  cuts: readonly FillCut[],
  planned: readonly Planned[],
  opts: FillOpts,
  now: Date = new Date(),
): FillResult | { ok: false; problem: string } {
  if (!isPlanDate(opts.start)) return { ok: false, problem: "The start date must be a real day, written YYYY-MM-DD." };
  if (!intIn(opts.feedPerDay, 1, 3)) return { ok: false, problem: "Feed posts per day must be 1, 2 or 3." };
  if (!intIn(opts.trialPerDay, 0, 3)) return { ok: false, problem: "Trial Reels per day must be 0, 1, 2 or 3." };

  const used = new Map<string, Record<Lane, number>>();
  const usedOn = (date: string): Record<Lane, number> => {
    let u = used.get(date);
    if (!u) { u = { feed: 0, trial: 0 }; used.set(date, u); }
    return u;
  };
  for (const c of planned) {
    if (laneOf(c.plan) === "trial") usedOn(c.plan.date).trial += 1;
    else if (isFeedPost(c)) usedOn(c.plan.date).feed += 1;
  }

  const queue = cuts.filter((c) => !isPictureStory(c));
  const placed: FillPlaced[] = [];
  const left: FillLeft[] = cuts.filter(isPictureStory).map((c) => ({ ref: c.ref, reason: "A photo Story takes no feed or trial slot. Give it a day on its own." }));
  const horizon = now.getTime() + 60_000;

  const place = (cut: FillCut, date: string, lane: Lane, time: string): boolean => {
    const made = newPlan(cut, date, lane);
    if (!made.ok) { left.push({ ref: cut.ref, reason: made.problem }); return true; }
    const plan = { ...made.plan, time };
    if (planInstant(plan).getTime() < horizon) return false;
    placed.push({ ref: cut.ref, plan });
    return true;
  };

  for (let i = 0; i < MAX_DAYS && queue.length > 0; i += 1) {
    const date = addDays(opts.start, i);
    const u = usedOn(date);
    const feedTimes = FEED_TIMES(date);
    for (let slot = u.feed; slot < opts.feedPerDay && queue.length > 0; slot += 1) {
      if (place(queue[0]!, date, "feed", feedTimes[slot]!)) { queue.shift(); u.feed += 1; }
    }
    for (let slot = u.trial; slot < opts.trialPerDay; slot += 1) {
      const at = queue.findIndex((c) => !isPictureCut(c));
      if (at < 0) break;
      if (place(queue[at]!, date, "trial", TRIAL_TIMES[slot]!)) { queue.splice(at, 1); u.trial += 1; }
    }
  }

  for (const c of queue) left.push({ ref: c.ref, reason: "There was no room for it in the next two years of the plan." });
  const dates = placed.map((p) => p.plan.date).sort();
  return { ok: true, placed, left, first: dates[0] ?? null, last: dates[dates.length - 1] ?? null };
}
