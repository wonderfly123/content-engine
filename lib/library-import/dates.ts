/**
 * Capture times and the event dates derived from them. Times are kept as the wall-clock digits the source gave
 * (a manifest says `2025-02-04 14:48:55`; a photo's EXIF says `2025:02:04 14:48:55`), stored as if they were UTC:
 * no zone shift is invented, so 14:48 stays 14:48 in the library whatever zone the server runs in. Pure.
 */

const MS_DAY = 86_400_000;
/** Footage within this many days of the earliest counts as one day's event (the event date is that earliest day). */
export const SAME_EVENT_DAYS = 3;

/** `2025-02-04 14:48:55` or `2025:02:04 14:48:55` (or with a T / Z) to an ISO string with the same digits, else null. */
export function parseCaptured(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const m = /^(\d{4})[-:](\d{2})[-:](\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.exec(raw.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  const t = Date.UTC(y, mo - 1, d, h, mi, s);
  const back = new Date(t);
  // Reject 2025-02-31 and the like (Date.UTC would roll them over).
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || y < 1990 || y > 2100) return null;
  return back.toISOString();
}

export interface EventDates {
  /** "YYYY-MM" */
  month: string;
  /** "YYYY-MM-DD" when everything was shot within a few days, else null. */
  eventDate: string | null;
  /** Where the month came from. */
  from: "captured" | "folder";
}

/**
 * The event's month and date from its footage's capture times: the most common month (a tie goes to the earlier),
 * and the earliest day when all the footage lies within a few days. Without any capture time, the folder's month.
 */
export function deriveEventDates(capturedIso: readonly string[], folderMonth: string): EventDates {
  const times = capturedIso.map((c) => Date.parse(c)).filter((t) => Number.isFinite(t)).sort((a, b) => a - b);
  if (times.length === 0) return { month: folderMonth, eventDate: null, from: "folder" };
  const byMonth = new Map<string, number>();
  for (const t of times) {
    const k = new Date(t).toISOString().slice(0, 7);
    byMonth.set(k, (byMonth.get(k) ?? 0) + 1);
  }
  const month = [...byMonth].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
  const dayOf = (t: number) => Math.floor(t / MS_DAY);
  const span = dayOf(times[times.length - 1]) - dayOf(times[0]);
  return { month, eventDate: span <= SAME_EVENT_DAYS ? new Date(times[0]).toISOString().slice(0, 10) : null, from: "captured" };
}
