/**
 * Plain calendar dates as "YYYY-MM-DD" strings, with no time zone in them. Everything here works on year/month/day
 * numbers (UTC only to count days), so a date never shifts when the person's time zone differs from the server's.
 */
export interface Ymd {
  y: number;
  m: number; // 1-12
  d: number; // 1-31
}

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

export const daysInMonth = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** "2026-06-08" to its parts; null for anything that is not a real calendar date ("2026-02-30", "June 8"). */
export function parseYmd(s: string | null | undefined): Ymd | null {
  const hit = s ? YMD.exec(s) : null;
  if (!hit) return null;
  const y = Number(hit[1]);
  const m = Number(hit[2]);
  const d = Number(hit[3]);
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return { y, m, d };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
export const formatYmd = ({ y, m, d }: Ymd): string => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

/** "Jun 8, 2026", or "" when the value is not a date. */
export function displayYmd(s: string | null | undefined): string {
  const p = parseYmd(s);
  return p ? `${MONTHS[p.m - 1]} ${p.d}, ${p.y}` : "";
}

/** The date `days` after (or before, when negative) the given one. */
export function addDays(s: string, days: number): string {
  const p = parseYmd(s);
  if (!p) return s;
  const t = new Date(Date.UTC(p.y, p.m - 1, p.d + days));
  return formatYmd({ y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() });
}

/** The same day-of-month `months` later, held to the last day of a shorter month (Jan 31 + 1 = Feb 28). */
export function addMonths(s: string, months: number): string {
  const p = parseYmd(s);
  if (!p) return s;
  const index = p.y * 12 + (p.m - 1) + months;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return formatYmd({ y, m, d: Math.min(p.d, daysInMonth(y, m)) });
}

/** Today in the person's own calendar (their local day, not UTC's). */
export function todayYmd(now: Date = new Date()): string {
  return formatYmd({ y: now.getFullYear(), m: now.getMonth() + 1, d: now.getDate() });
}

export interface GridDay {
  ymd: string;
  day: number;
  inMonth: boolean;
}

/** The month as whole weeks (Sunday first), 6 rows of 7, with the neighbouring months' days filling the ends. */
export function monthGrid(y: number, m: number): GridDay[][] {
  const lead = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
  const first = formatYmd({ y, m, d: 1 });
  const weeks: GridDay[][] = [];
  for (let w = 0; w < 6; w++) {
    const row: GridDay[] = [];
    for (let i = 0; i < 7; i++) {
      const ymd = addDays(first, w * 7 + i - lead);
      const p = parseYmd(ymd)!;
      row.push({ ymd, day: p.d, inMonth: p.y === y && p.m === m });
    }
    weeks.push(row);
  }
  return weeks;
}

/** A month as "YYYY-MM" (no day, no time zone). */
export interface Ym {
  y: number;
  m: number; // 1-12
}

/** "2025-06" to its parts; null for anything else ("2025-13", "2025-6", "June"). */
export function parseYm(s: string | null | undefined): Ym | null {
  const hit = s ? /^(\d{4})-(\d{2})$/.exec(s) : null;
  if (!hit) return null;
  const m = Number(hit[2]);
  return m >= 1 && m <= 12 ? { y: Number(hit[1]), m } : null;
}

export const formatYm = ({ y, m }: Ym): string => `${pad(y, 4)}-${pad(m)}`;

/** "Jun 2025", or "" when the value is not a month. */
export function displayYm(s: string | null | undefined): string {
  const p = parseYm(s);
  return p ? `${MONTHS[p.m - 1]} ${p.y}` : "";
}

/** The month `months` after (or before, when negative) the given one; an invalid value comes back unchanged. */
export function addYm(s: string, months: number): string {
  const p = parseYm(s);
  if (!p) return s;
  const index = p.y * 12 + (p.m - 1) + months;
  return formatYm({ y: Math.floor(index / 12), m: (index % 12) + 1 });
}

/** The current month in the person's own calendar. */
export const currentYm = (now: Date = new Date()): string => formatYm({ y: now.getFullYear(), m: now.getMonth() + 1 });

