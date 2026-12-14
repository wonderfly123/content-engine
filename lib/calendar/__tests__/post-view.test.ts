import { describe, expect, it } from "vitest";
import {
  captionStart, cutsByPost, laneOfMark, localDayOf, postCaption, postCollaborators, postLanes, postMark, postName, postsByDay, postTags,
  scheduledSummary, shortTime, statusMark, type PostCut, type PostLike,
} from "../post-view";
import { dateOf, stepDate, viewOf, viewRange } from "../views";
import { laneWeeks, spanDays } from "@/lib/reels/plan-layout";

// Instants built from local parts, so the tests hold in any time zone.
const at = (y: number, mo: number, d: number, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).toISOString();
const post = (over: Partial<PostLike> = {}): PostLike => ({ id: "p1", format: "reel", status: "queued", scheduledFor: at(2027, 1, 30, 9), caption: "", metaJson: null, ...over });
const cut = (over: Partial<PostCut> = {}): PostCut => ({ title: "Taco Bell: setting up the cart", kind: "video", ...over }) as PostCut;

describe("postMark", () => {
  it("reads the cut first: picture piece, Story, trial, Reels tab only, grid", () => {
    expect(postMark(post(), cut({ kind: "carousel" }))).toBe("carousel");
    expect(postMark(post(), cut({ kind: "image" }))).toBe("carousel");
    expect(postMark(post(), cut({ placement: "story" }))).toBe("story");
    expect(postMark(post(), cut({ trial: "manual" }))).toBe("trial");
    expect(postMark(post(), cut({ placement: "reels-only" }))).toBe("reels");
    expect(postMark(post(), cut())).toBe("grid");
  });
  it("without a cut, reads the draft's format and meta", () => {
    expect(postMark(post({ format: "story" }))).toBe("story");
    expect(postMark(post({ format: "carousel" }))).toBe("carousel");
    expect(postMark(post({ format: "image" }))).toBe("carousel");
    expect(postMark(post({ metaJson: { trialReel: "auto" } }))).toBe("trial");
    expect(postMark(post({ metaJson: { trialReel: null, reelsOnly: true } }))).toBe("reels");
    expect(postMark(post())).toBe("grid");
  });
  it("puts trials in the Trial lane and everything else in Feed", () => {
    expect(laneOfMark("trial")).toBe("trial");
    for (const m of ["grid", "reels", "carousel", "story"] as const) expect(laneOfMark(m)).toBe("feed");
  });
});

describe("postName", () => {
  it("is the cut's title, then the draft's title, then the caption's first words, then what it is", () => {
    expect(postName(post({ caption: "Hello there" }), cut())).toBe("Taco Bell: setting up the cart");
    expect(postName(post({ caption: "Hello there", metaJson: { title: "Draft title" } }))).toBe("Draft title");
    expect(postName(post({ caption: "Fresh coconuts at the festival today with the whole crew\nsecond line" }))).toBe("Fresh coconuts at the festival today…");
    expect(postName(post({ caption: "Short one" }))).toBe("Short one");
    expect(postName(post({ format: "story" }))).toBe("Story");
    expect(postName(post({ metaJson: { trialReel: "manual" } }))).toBe("Trial Reel");
    expect(postName(post(), cut({ title: "  ", caption: "From the cut caption" }))).toBe("From the cut caption");
  });
  it("captionStart keeps the first line and cuts long ones short", () => {
    expect(captionStart("")).toBe("");
    expect(captionStart(null)).toBe("");
    expect(captionStart("  one  two \nthree")).toBe("one two");
    expect(captionStart("a b c d", 2)).toBe("a b…");
  });
});

describe("caption, collaborators and tags", () => {
  it("prefers the cut, then the draft", () => {
    expect(postCaption(post({ caption: "draft" }), cut({ caption: " cut " }))).toBe("cut");
    expect(postCaption(post({ caption: " draft " }), null)).toBe("draft");
    expect(postCollaborators(post({ metaJson: { collaborators: ["a"] } }), cut({ approval: { when: "x", mode: "normal", collaborators: ["b"] } }))).toEqual(["b"]);
    expect(postCollaborators(post({ metaJson: { collaborators: ["a", 3, ""] } }))).toEqual(["a"]);
    expect(postCollaborators(post())).toEqual([]);
    expect(postTags(post({ metaJson: { userTags: ["t"] } }))).toEqual(["t"]);
    expect(postTags(post(), cut({ userTags: ["u"] }))).toEqual(["u"]);
  });
});

describe("statusMark", () => {
  it("marks only what means something", () => {
    expect(statusMark("queued")).toBeNull();
    expect(statusMark("failed")).toBe("failed");
    expect(statusMark("publishing")).toBe("publishing");
    expect(statusMark("published")).toBe("published");
  });
});

describe("cutsByPost", () => {
  it("maps scheduled and posted cuts by their post id", () => {
    const map = cutsByPost([
      { postId: "a", stage: "scheduled" },
      { postId: "b", stage: "posted" },
      { postId: "c", stage: "final_review" },
      { stage: "scheduled" },
    ] as never[]);
    expect([...map.keys()].sort()).toEqual(["a", "b"]);
  });
});

describe("days and times", () => {
  it("localDayOf and shortTime read local time", () => {
    expect(localDayOf(at(2027, 1, 5, 23, 30))).toBe("2027-01-05");
    expect(shortTime(at(2027, 1, 5, 9))).toBe("9am");
    expect(shortTime(at(2027, 1, 5, 17, 30))).toBe("5:30pm");
    expect(shortTime(at(2027, 1, 5, 0, 5))).toBe("12:05am");
    expect(shortTime(at(2027, 1, 5, 12))).toBe("12pm");
  });
  it("postsByDay groups by local day, by time (the Day view)", () => {
    const day = postsByDay([
      post({ id: "late", scheduledFor: at(2027, 1, 30, 17) }),
      post({ id: "next", scheduledFor: at(2027, 1, 31, 9) }),
      post({ id: "early", scheduledFor: at(2027, 1, 30, 9) }),
    ]);
    expect(day.get("2027-01-30")?.map((p) => p.id)).toEqual(["early", "late"]);
    expect(day.get("2027-01-31")?.map((p) => p.id)).toEqual(["next"]);
    expect(day.get("2027-01-29")).toBeUndefined();
  });
  it("postLanes splits each day into Feed and Trial, and laneWeeks counts them", () => {
    const items = [
      { post: post({ id: "g", scheduledFor: at(2027, 1, 4, 17) }), mark: "grid" as const },
      { post: post({ id: "t", scheduledFor: at(2027, 1, 4, 9) }), mark: "trial" as const },
      { post: post({ id: "s", scheduledFor: at(2027, 1, 4, 8) }), mark: "story" as const },
    ];
    const lanes = postLanes(items);
    expect(lanes.get("2027-01-04")?.feed.map((i) => i.post.id)).toEqual(["s", "g"]);
    expect(lanes.get("2027-01-04")?.trial.map((i) => i.post.id)).toEqual(["t"]);
    const days = spanDays(["2027-01-04"], "2027-01-02");
    expect(days.map((d) => d.date)).toEqual(["2027-01-02", "2027-01-03", "2027-01-04"]);
    expect(laneWeeks(days, lanes)).toEqual([
      { date: "2027-01-02", start: 0, span: 2, feed: 0, trial: 0 },
      { date: "2027-01-04", start: 2, span: 1, feed: 2, trial: 1 },
    ]);
  });
});

describe("scheduledSummary", () => {
  const now = new Date(2026, 11, 13, 12);
  it("says the total and the last date", () => {
    expect(scheduledSummary(105, at(2027, 2, 5, 9), now)).toBe("105 scheduled · through Feb 5");
    expect(scheduledSummary(3, null, now)).toBe("3 scheduled");
    expect(scheduledSummary(0, null, now)).toBe("Nothing scheduled");
    expect(scheduledSummary(2, at(2028, 3, 1, 9), now)).toBe("2 scheduled · through Mar 1, 2028");
  });
});

describe("calendar views", () => {
  it("reads the view from the URL, Month for anything else", () => {
    expect(viewOf("day")).toBe("day");
    expect(viewOf("week")).toBe("week");
    expect(viewOf("year")).toBe("month");
    expect(viewOf(null)).toBe("month");
  });
  it("steps by a month, a week or a day", () => {
    const d = new Date(2027, 0, 30);
    expect(stepDate("day", d, 1).getDate()).toBe(31);
    expect(stepDate("week", d, -1).getDate()).toBe(23);
    expect(stepDate("month", d, 1).getMonth()).toBe(1);
  });
  it("a day's window is that local day", () => {
    const { from, to } = viewRange("day", new Date(2027, 0, 30, 15));
    expect(localDayOf(from)).toBe("2027-01-30");
    expect(localDayOf(to)).toBe("2027-01-30");
    expect(from.getHours()).toBe(0);
  });
  it("dateOf reads ?date= as the local day, not UTC midnight", () => {
    expect(localDayOf(dateOf("2027-01-30"))).toBe("2027-01-30");
    const now = new Date(2026, 11, 13);
    expect(dateOf("nonsense", now)).toBe(now);
    expect(dateOf(null, now)).toBe(now);
  });
});
