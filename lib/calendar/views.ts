/** The Calendar's views (Month, Week, Day): which one a URL asks for, a step back or forward, and the window each fetches. */
import { addDays, addMonths, addWeeks, endOfDay, endOfMonth, endOfWeek, startOfDay, startOfMonth, startOfWeek } from "date-fns";

export type CalendarView = "month" | "week" | "day";
export const CALENDAR_VIEWS: readonly CalendarView[] = ["month", "week", "day"];

/** The view a `?view=` value asks for; Month for anything else. */
export const viewOf = (v: string | null | undefined): CalendarView => (CALENDAR_VIEWS.includes(v as CalendarView) ? (v as CalendarView) : "month");

/** One step back or forward in a view: a month, a week or a day. */
export function stepDate(view: CalendarView, date: Date, n: number): Date {
  return view === "month" ? addMonths(date, n) : view === "week" ? addWeeks(date, n) : addDays(date, n);
}

/** The window a view fetches: the whole weeks around a month, a week (Sunday first), or one day. */
export function viewRange(view: CalendarView, date: Date): { from: Date; to: Date } {
  if (view === "day") return { from: startOfDay(date), to: endOfDay(date) };
  if (view === "week") return { from: startOfWeek(date, { weekStartsOn: 0 }), to: endOfWeek(date, { weekStartsOn: 0 }) };
  return { from: startOfWeek(startOfMonth(date), { weekStartsOn: 0 }), to: endOfWeek(endOfMonth(date), { weekStartsOn: 0 }) };
}

/** `?date=YYYY-MM-DD` as that local day (a bare `new Date("2026-12-14")` is UTC midnight: the day before, west of London); today otherwise. */
export function dateOf(param: string | null | undefined, now: Date = new Date()): Date {
  if (param && /^\d{4}-\d{2}-\d{2}$/.test(param)) {
    const d = new Date(`${param}T00:00:00`);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return now;
}
