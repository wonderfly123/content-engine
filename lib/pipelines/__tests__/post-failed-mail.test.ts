import { describe, expect, it } from "vitest";
import { captionOpening, formatScheduledTime, postFailedEmail } from "../post-failed-mail";

describe("postFailedEmail", () => {
  const when = new Date("2026-12-14T14:00:00Z");

  it("builds the subject and plain lines", () => {
    const m = postFailedEmail({ brandName: "Windandsea", scheduledFor: when, caption: "Fresh coconuts at the beach today", error: "graph 500", attempts: 3 });
    expect(m.subject).toBe("A post didn't go out: Windandsea");
    expect(m.lines).toEqual([
      "Brand: Windandsea",
      "Scheduled for: Mon, Dec 14, 2026, 6:00 AM PST",
      "Caption: Fresh coconuts at the beach today",
      "Error: graph 500",
      "It was tried 3 times and won't be retried.",
    ]);
    expect(m.link).toBe("/calendar");
  });

  it("skips the caption line when there is none", () => {
    const m = postFailedEmail({ brandName: "B", scheduledFor: when, caption: "  ", error: "x", attempts: 3 });
    expect(m.lines.some((l) => l.startsWith("Caption:"))).toBe(false);
  });

  it("skips the time when it is missing", () => {
    const m = postFailedEmail({ brandName: "B", scheduledFor: null, error: "x", attempts: 3 });
    expect(m.lines.some((l) => l.startsWith("Scheduled for:"))).toBe(false);
  });

  it("shortens a long caption to one line", () => {
    const out = captionOpening(`${"word ".repeat(40)}\nmore`)!;
    expect(out.endsWith("...")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(83);
    expect(out).not.toContain("\n");
  });

  it("formats in the requested zone", () => {
    expect(formatScheduledTime(when, "UTC")).toContain("2:00 PM UTC");
  });
});
