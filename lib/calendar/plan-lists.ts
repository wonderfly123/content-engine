/**
 * The Calendar's read-only view of the Posting plan: cuts in Final review that have a date but are not on Instagram
 * yet. Pure and safe for the browser.
 */
import { withCut } from "@/lib/reels/cut-display";
import { planInstant } from "@/lib/reels/plan";
import { plannedCuts, type PlanCut, type Planned } from "@/lib/reels/plan-layout";

/** Where a planned cut opens: the Plan page with that cut selected (`?cut=<ref>`, the parameter the Plan page reads). */
export const planHref = (ref: string): string => `/instagram/plan?${withCut("", ref)}`;

/**
 * Planned cuts: in Final review with a date, soonest first. A cut that is scheduled has left Final review (its plan
 * was dropped), so it shows as a post, never here as well.
 */
export const plannedOnly = <T extends PlanCut>(cuts: readonly T[]): Planned<T>[] => plannedCuts(cuts);

/** The planned cuts of each local day (YYYY-MM-DD), by time. */
export function plannedByDay<T extends Planned>(planned: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const cut of planned) {
    const list = out.get(cut.plan.date) ?? [];
    list.push(cut);
    out.set(cut.plan.date, list);
  }
  for (const list of out.values()) list.sort((a, b) => planInstant(a.plan).getTime() - planInstant(b.plan).getTime() || a.ref.localeCompare(b.ref));
  return out;
}
