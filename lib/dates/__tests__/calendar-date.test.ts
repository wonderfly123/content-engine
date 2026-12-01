import { describe, expect, it } from "vitest";
import { addDays, addMonths, addYm, currentYm, displayYm, formatYm, parseYm, daysInMonth, displayYmd, formatYmd, monthGrid, parseYmd, todayYmd } from "../calendar-date";

describe("parseYmd / formatYmd", () => {
  it("round-trips a date without changing it", () => {
    for (const s of ["2026-06-08", "2024-02-29", "2026-12-31", "2026-01-01"]) expect(formatYmd(parseYmd(s)!)).toBe(s);
  });
  it("rejects what is not a real calendar date", () => {
    for (const s of ["2026-02-30", "2025-02-29", "2026-13-01", "2026-00-10", "2026-06-00", "2026-6-8", "June 8", "", "2026-06-08T00:00:00Z"]) expect(parseYmd(s), s).toBeNull();
    expect(parseYmd(null)).toBeNull();
  });
  it("does not shift with the process time zone", () => {
    const before = process.env.TZ;
    for (const tz of ["Pacific/Honolulu", "Pacific/Kiritimati", "UTC"]) {
      process.env.TZ = tz;
      expect(formatYmd(parseYmd("2026-06-08")!)).toBe("2026-06-08");
      expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
      expect(displayYmd("2026-01-01")).toBe("Jan 1, 2026");
    }
    process.env.TZ = before;
  });
});

describe("displayYmd", () => {
  it("shows short month, day and year; empty for a non-date", () => {
    expect(displayYmd("2026-06-08")).toBe("Jun 8, 2026");
    expect(displayYmd("2026-12-25")).toBe("Dec 25, 2026");
    expect(displayYmd("nope")).toBe("");
    expect(displayYmd(null)).toBe("");
  });
});

describe("addDays / addMonths", () => {
  it("crosses month and year ends", () => {
    expect(addDays("2026-01-31", 1)).toBe("2026-02-01");
    expect(addDays("2026-01-01", -1)).toBe("2025-12-31");
    expect(addDays("2024-02-28", 2)).toBe("2024-03-01");
    expect(addDays("2026-06-08", -7)).toBe("2026-06-01");
  });
  it("moves months and holds the day to the month's end", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2024-01-31", 1)).toBe("2024-02-29");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonths("2026-01-15", -1)).toBe("2025-12-15");
    expect(addMonths("2026-06-08", -18)).toBe("2024-12-08");
  });
  it("counts days in a month", () => {
    expect(daysInMonth(2026, 2)).toBe(28);
    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2026, 12)).toBe(31);
  });
});

describe("monthGrid", () => {
  it("is 6 weeks of 7, Sunday first, with the month's days in order", () => {
    const grid = monthGrid(2026, 6); // June 1, 2026 is a Monday
    expect(grid).toHaveLength(6);
    for (const w of grid) expect(w).toHaveLength(7);
    expect(grid[0][0]).toEqual({ ymd: "2026-05-31", day: 31, inMonth: false });
    expect(grid[0][1]).toEqual({ ymd: "2026-06-01", day: 1, inMonth: true });
    const inMonth = grid.flat().filter((d) => d.inMonth);
    expect(inMonth.map((d) => d.day)).toEqual(Array.from({ length: 30 }, (_, i) => i + 1));
    expect(grid[5][6].ymd).toBe("2026-07-11");
  });
  it("starts on the 1st when it is a Sunday, and handles February in a leap year", () => {
    expect(monthGrid(2026, 2)[0][0]).toEqual({ ymd: "2026-02-01", day: 1, inMonth: true });
    expect(monthGrid(2024, 2).flat().filter((d) => d.inMonth)).toHaveLength(29);
  });
});

describe("todayYmd", () => {
  it("uses the local calendar day", () => {
    expect(todayYmd(new Date(2026, 5, 8, 23, 59))).toBe("2026-06-08");
    expect(todayYmd(new Date(2026, 0, 1, 0, 0))).toBe("2026-01-01");
  });
});

describe("month helpers (YYYY-MM)", () => {
  it("parses real months only", () => {
    expect(parseYm("2025-06")).toEqual({ y: 2025, m: 6 });
    for (const bad of ["2025-13", "2025-00", "2025-6", "2025-06-01", "June", "", null, undefined]) expect(parseYm(bad), String(bad)).toBeNull();
  });
  it("formats and displays", () => {
    expect(formatYm({ y: 2025, m: 6 })).toBe("2025-06");
    expect(displayYm("2025-06")).toBe("Jun 2025");
    expect(displayYm("nope")).toBe("");
  });
  it("adds months across year ends, and years as 12 months", () => {
    expect(addYm("2025-11", 3)).toBe("2026-02");
    expect(addYm("2025-01", -1)).toBe("2024-12");
    expect(addYm("2025-06", 12)).toBe("2026-06");
    expect(addYm("bad", 1)).toBe("bad");
  });
  it("uses the local current month", () => {
    expect(currentYm(new Date(2026, 11, 31, 23, 59))).toBe("2026-12");
    expect(currentYm(new Date(2026, 0, 1))).toBe("2026-01");
  });
});
