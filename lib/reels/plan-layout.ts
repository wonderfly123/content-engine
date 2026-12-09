/**
 * How the Plan page lays out the planned cuts: one column per day, the season band over it, two lanes (Feed: what
 * followers see, Trial: non-followers only), week labels with counts, and the problems each planned post has.
 * Pure and safe for the browser.
 */
import type { ReelCutView } from "./stores/types";
import { isTrialMode, planInstant, type CutPlan, type PlanSeason } from "./plan";

/** The parts of a cut the layout reads: a test can pass a plain object. */
export type PlanCut = Pick<ReelCutView, "ref" | "title" | "kind" | "caption" | "coverAt" | "stage"> & { plan?: CutPlan };
export type Planned<T extends PlanCut = PlanCut> = T & { plan: CutPlan };

export type Lane = "feed" | "trial";
export const LANES: Lane[] = ["feed", "trial"];

export const isPictureCut = (cut: Pick<ReelCutView, "kind">): boolean => cut.kind === "carousel" || cut.kind === "image";
export const laneOf = (plan: Pick<CutPlan, "mode">): Lane => (isTrialMode(plan.mode) ? "trial" : "feed");

/** The small marker on a tile: grid Reel, Reels tab only, carousel or picture, Story, trial. */
export type PlaceMark = "grid" | "reels" | "carousel" | "story" | "trial";
export function placeMark(cut: Planned): PlaceMark {
  if (isPictureCut(cut)) return "carousel";
  if (isTrialMode(cut.plan.mode)) return "trial";
  return cut.plan.mode === "story" ? "story" : cut.plan.mode === "reels-only" ? "reels" : "grid";
}
/** On the profile grid once posted: a grid Reel, a carousel or a picture post. */
export const onGrid = (cut: Planned): boolean => isPictureCut(cut) || cut.plan.mode === "normal";
/** A post followers see in their feed (grid, Reels tab, carousel), which the "two the same day" check counts. Not a Story or a trial. */
export const isFeedPost = (cut: Planned): boolean => laneOf(cut.plan) === "feed" && cut.plan.mode !== "story";

/** Cuts in Final review that carry a plan, soonest first. */
export function plannedCuts<T extends PlanCut>(cuts: readonly T[]): Planned<T>[] {
  return cuts
    .filter((c): c is Planned<T> => c.stage === "final_review" && Boolean(c.plan))
    .sort((a, b) => `${a.plan.date} ${a.plan.time}`.localeCompare(`${b.plan.date} ${b.plan.time}`) || a.ref.localeCompare(b.ref));
}
/** Cuts in Final review with no plan yet (the tray). */
export const unplannedCuts = <T extends PlanCut>(cuts: readonly T[]): T[] => cuts.filter((c) => c.stage === "final_review" && !c.plan);

// Day arithmetic on YYYY-MM-DD strings, in UTC so a clock change never skips or repeats a day.
const toUtc = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const fromUtc = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
export const addDays = (date: string, n: number): string => fromUtc(toUtc(date) + n * 86_400_000);
export const daysBetween = (a: string, b: string): number => Math.round((toUtc(b) - toUtc(a)) / 86_400_000);
/** Today in the viewer's local time, as YYYY-MM-DD. */
export function localDay(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export interface PlanDay {
  date: string;
  /** 0 = Sunday ... 6 = Saturday. */
  weekday: number;
  weekend: boolean;
  today: boolean;
}

/**
 * Every day from the first planned date to the last, plus `after` more days to drop onto. With nothing planned:
 * `emptyDays` days from tomorrow (none by default).
 */
export function planDays(cuts: readonly Planned[], today: string, { after = 0, emptyDays = 0 }: { after?: number; emptyDays?: number } = {}): PlanDay[] {
  const dates = cuts.map((c) => c.plan.date).sort();
  if (dates.length === 0 && emptyDays === 0) return [];
  const first = dates[0] ?? addDays(today, 1);
  const count = dates.length ? daysBetween(first, dates[dates.length - 1]!) + 1 + after : emptyDays;
  return Array.from({ length: count }, (_, i) => {
    const date = addDays(first, i);
    const weekday = new Date(toUtc(date)).getUTCDay();
    return { date, weekday, weekend: weekday === 0 || weekday === 6, today: date === today };
  });
}

/** The posts of each day in each lane, by time (several in one lane stack). */
export function dayLanes<T extends Planned>(cuts: readonly T[]): Map<string, Record<Lane, T[]>> {
  const out = new Map<string, Record<Lane, T[]>>();
  for (const c of cuts) {
    const day = out.get(c.plan.date) ?? { feed: [], trial: [] };
    day[laneOf(c.plan)].push(c);
    out.set(c.plan.date, day);
  }
  for (const day of out.values()) for (const lane of LANES) day[lane].sort((a, b) => a.plan.time.localeCompare(b.plan.time) || a.ref.localeCompare(b.ref));
  return out;
}

export interface SeasonSegment {
  season: PlanSeason;
  /** The first day's index in `days`, and how many days it runs. */
  start: number;
  span: number;
}

/**
 * @deprecated The timeline no longer shows a season band. TODO: remove once plan-view.tsx stops importing it.
 * The season band: each day takes the season most of its posts carry (a named season beats evergreen; ties go to
 * the earliest post). A day with no posts continues the day before. Runs of one season merge into one segment.
 */
export function seasonSegments(days: readonly PlanDay[], cuts: readonly Planned[]): SeasonSegment[] {
  const byDay = new Map<string, PlanSeason[]>();
  for (const c of [...cuts].sort((a, b) => a.plan.time.localeCompare(b.plan.time))) {
    if (c.plan.season) byDay.set(c.plan.date, [...(byDay.get(c.plan.date) ?? []), c.plan.season]);
  }
  const pick = (list: PlanSeason[]): PlanSeason => {
    const named = list.filter((s) => s !== "ever");
    if (named.length === 0) return "ever";
    const count = new Map<PlanSeason, number>();
    for (const s of named) count.set(s, (count.get(s) ?? 0) + 1);
    return named.reduce((best, s) => (count.get(s)! > count.get(best)! ? s : best), named[0]!);
  };
  const segments: SeasonSegment[] = [];
  let current: PlanSeason | null = null;
  days.forEach((d, i) => {
    const list = byDay.get(d.date);
    const season = list ? pick(list) : current;
    if (!season) return;
    const last = segments[segments.length - 1];
    if (last && last.season === season && last.start + last.span === i) last.span += 1;
    else segments.push({ season, start: i, span: 1 });
    current = season;
  });
  return segments;
}

export interface PlanWeek {
  /** The week's first shown day (a Monday, or the plan's first day). */
  date: string;
  start: number;
  span: number;
  feed: number;
  trial: number;
}

/** Weeks Monday to Sunday under the columns, with how many feed and trial posts each holds. */
export function planWeeks(days: readonly PlanDay[], cuts: readonly Planned[]): PlanWeek[] {
  const lanes = dayLanes(cuts);
  const weeks: PlanWeek[] = [];
  days.forEach((d, i) => {
    let week = weeks[weeks.length - 1];
    if (!week || d.weekday === 1) {
      week = { date: d.date, start: i, span: 0, feed: 0, trial: 0 };
      weeks.push(week);
    }
    week.span += 1;
    week.feed += lanes.get(d.date)?.feed.length ?? 0;
    week.trial += lanes.get(d.date)?.trial.length ?? 0;
  });
  return weeks;
}

export type ProblemCode = "no-caption" | "no-cover" | "trial-collabs" | "past" | "same-day";
export interface PlanProblem {
  code: ProblemCode;
  text: string;
  /** Blocks scheduling (the cut is skipped by Schedule all). A warning does not. */
  blocker: boolean;
}

/** What is wrong with a planned post, blockers first. `all` is every planned cut (for the same-day check). */
export function planProblems(cut: Planned, all: readonly Planned[], now: Date = new Date()): PlanProblem[] {
  const out: PlanProblem[] = [];
  const story = cut.plan.mode === "story";
  if (!story && !(cut.caption ?? "").trim()) out.push({ code: "no-caption", text: "No caption", blocker: true });
  if (!story && !isPictureCut(cut) && cut.coverAt == null) out.push({ code: "no-cover", text: "Needs a cover", blocker: true });
  if (isTrialMode(cut.plan.mode) && cut.plan.collaborators.length > 0) out.push({ code: "trial-collabs", text: "Collaborators on a trial Reel", blocker: true });
  if (planInstant(cut.plan).getTime() < now.getTime() + 60_000) out.push({ code: "past", text: "Date is in the past", blocker: true });
  if (isFeedPost(cut) && all.some((o) => o.ref !== cut.ref && o.plan.date === cut.plan.date && isFeedPost(o))) {
    out.push({ code: "same-day", text: "Two feed posts this day", blocker: false });
  }
  return out;
}
export const hasBlocker = (problems: readonly PlanProblem[]): boolean => problems.some((p) => p.blocker);

/**
 * The plan after a tile is dropped on `date` in `lane`. Into Trial: a trial Reel by hand, without collaborators
 * (a trial takes none). Into Feed from Trial: Reels tab only (it does not change the grid until someone picks it).
 * The same lane keeps the placement. A carousel or picture post cannot go to Trial.
 */
export function movePlan(plan: CutPlan, date: string, lane: Lane, picture: boolean): { ok: true; plan: CutPlan; droppedCollabs: boolean } | { ok: false; problem: string } {
  if (lane === laneOf(plan)) return { ok: true, plan: { ...plan, date }, droppedCollabs: false };
  if (lane === "trial") {
    if (picture) return { ok: false, problem: "A carousel or picture post can't be a trial Reel." };
    return { ok: true, plan: { ...plan, date, mode: "trial-manual", collaborators: [] }, droppedCollabs: plan.collaborators.length > 0 };
  }
  return { ok: true, plan: { ...plan, date, mode: "reels-only" }, droppedCollabs: false };
}

/** The first day from tomorrow with no feed post planned: where "Add to plan" puts a cut. */
export function nextFreeFeedDay(cuts: readonly Planned[], today: string): string {
  const taken = new Set(cuts.filter(isFeedPost).map((c) => c.plan.date));
  let day = addDays(today, 1);
  while (taken.has(day)) day = addDays(day, 1);
  return day;
}

/**
 * The plan a cut from the tray gets when dropped on `date` in `lane`: feed at 11:00, trial at 17:00 (the plan's usual
 * slots). A video in Feed goes to the Reels tab only until someone picks the grid; a picture piece is a grid post. In
 * Feed it keeps the collaborators chosen in Final review; a trial takes none.
 */
export function newPlan(cut: Pick<ReelCutView, "kind" | "collaborators">, date: string, lane: Lane): { ok: true; plan: CutPlan } | { ok: false; problem: string } {
  const picture = isPictureCut(cut);
  if (lane === "trial") {
    if (picture) return { ok: false, problem: "A carousel or picture post can't be a trial Reel." };
    return { ok: true, plan: { date, time: "17:00", mode: "trial-manual", collaborators: [] } };
  }
  return { ok: true, plan: { date, time: "11:00", mode: picture ? "normal" : "reels-only", collaborators: [...(cut.collaborators ?? [])].slice(0, 3) } };
}
