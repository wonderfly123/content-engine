import { describe, expect, it } from "vitest";
import { problemTab, shortWhen, summaryLine, whereLabel } from "../post-summary";

describe("summaryLine", () => {
  const when = new Date(2027, 0, 14, 11, 0);

  it("says the time, where it goes, collabs and tags", () => {
    expect(summaryLine({ when, where: "Reels and grid", collabs: 1, tags: 2 })).toBe("Jan 14, 11:00 AM · Reels and grid · 1 collab · 2 tagged");
  });

  it("leaves out collabs and tags when there are none, and plurals collabs", () => {
    expect(summaryLine({ when, where: "Trial Reel", collabs: 0, tags: 0 })).toBe("Jan 14, 11:00 AM · Trial Reel");
    expect(summaryLine({ when, where: "Carousel", collabs: 3, tags: 0 })).toBe("Jan 14, 11:00 AM · Carousel · 3 collabs");
  });

  it("a Story shows no collabs, and its tags as mentions", () => {
    expect(summaryLine({ when, where: "Story", collabs: 2, tags: 4 })).toBe("Jan 14, 11:00 AM · Story · 4 mentioned");
  });

  it("takes the datetime-local text and says so when there is no time", () => {
    expect(summaryLine({ when: "2027-03-02T15:05", where: "Reels and grid", collabs: 0, tags: 0 })).toBe("Mar 2, 3:05 PM · Reels and grid");
    expect(summaryLine({ when: "", where: "Story", collabs: 0, tags: 0 })).toBe("No time yet · Story");
  });
});

describe("shortWhen", () => {
  it("writes midnight and noon as 12", () => {
    expect(shortWhen(new Date(2027, 5, 1, 0, 30))).toBe("Jun 1, 12:30 AM");
    expect(shortWhen(new Date(2027, 5, 1, 12, 0))).toBe("Jun 1, 12:00 PM");
    expect(shortWhen("not a date")).toBeNull();
  });
});

describe("whereLabel", () => {
  it("names each mode", () => {
    expect(whereLabel("normal")).toBe("Reels and grid");
    expect(whereLabel("reels-only")).toBe("Reels tab only");
    expect(whereLabel("trial-auto")).toBe("Trial Reel");
    expect(whereLabel("story")).toBe("Story");
  });
});

describe("problemTab", () => {
  it("points caption and people problems at their tab", () => {
    expect(problemTab("Caption is longer than 2200 characters")).toBe("caption");
    expect(problemTab("Up to 3 collaborators")).toBe("people");
    expect(problemTab("Instagram allows up to 20 people tagged on a post.")).toBe("people");
    expect(problemTab('"a..b" is not an Instagram username.')).toBe("people");
    expect(problemTab("A Story can't have collaborators.")).toBe("people");
    expect(problemTab("Instagram is not connected")).toBeNull();
  });
});
