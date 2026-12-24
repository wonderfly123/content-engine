/**
 * The Plan timeline's cells: the planned cuts together with the posts already scheduled, by day and lane, in time order.
 * A day is the viewer's local day: a plan's date is written that way, and a scheduled post's is read with `localDayOf`
 * as on the Calendar. Pure and safe for the browser.
 */
import { laneOfMark, localDayOf, postMark } from "@/lib/calendar/post-view";
import type { ScheduledItem } from "@/lib/instagram/grid";
import { LANES, laneOf, type Lane, type PlaceMark, type PlanCut, type Planned } from "./plan-layout";

/** One tile of the timeline. `ref` is unique among both kinds; `time` is HH:MM. */
export type PlanEntry<T extends PlanCut = PlanCut> =
  | { kind: "planned"; ref: string; time: string; cut: Planned<T> }
  | { kind: "scheduled"; ref: string; time: string; mark: PlaceMark; item: ScheduledItem };

/** A scheduled post's key on the timeline, which a cut's ref never matches. */
export const scheduledRef = (postId: string): string => `post:${postId}`;

/** The viewer's local time of an instant, as HH:MM (the form a plan's time takes). */
export function localTimeOf(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The entries of each day in each lane. A day with nothing has no key, so the keys are the days in use. */
export function planEntryLanes<T extends PlanCut>(planned: readonly Planned<T>[], scheduled: readonly ScheduledItem[]): Map<string, Record<Lane, PlanEntry<T>[]>> {
  const out = new Map<string, Record<Lane, PlanEntry<T>[]>>();
  const put = (date: string, lane: Lane, entry: PlanEntry<T>) => {
    const day = out.get(date) ?? { feed: [], trial: [] };
    day[lane].push(entry);
    out.set(date, day);
  };
  for (const cut of planned) put(cut.plan.date, laneOf(cut.plan), { kind: "planned", ref: cut.ref, time: cut.plan.time, cut });
  for (const item of scheduled) {
    const { post, cut } = item;
    const mark = postMark(post, cut);
    put(localDayOf(post.scheduledFor), laneOfMark(mark), { kind: "scheduled", ref: scheduledRef(post.id), time: localTimeOf(post.scheduledFor), mark, item });
  }
  for (const day of out.values()) for (const lane of LANES) day[lane].sort((a, b) => a.time.localeCompare(b.time) || a.ref.localeCompare(b.ref));
  return out;
}
