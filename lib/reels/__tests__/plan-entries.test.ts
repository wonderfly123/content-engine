import { describe, expect, it } from "vitest";
import type { ScheduledItem, ScheduledPost } from "@/lib/instagram/grid";
import { localTimeOf, planEntryLanes, scheduledRef } from "../plan-entries";
import { spanDays, type Planned } from "../plan-layout";
import type { ReelCutView } from "../stores/types";

// Instants built from local parts, so the tests hold in any time zone.
const at = (d: number, h: number, mi = 0) => new Date(2027, 0, d, h, mi).toISOString();
const planned = (ref: string, date: string, time: string, mode: "normal" | "trial-manual" = "normal") =>
  ({ ref, title: ref, kind: "video", stage: "final_review", plan: { date, time, mode, collaborators: [] } }) as unknown as Planned;
const item = (id: string, scheduledFor: string, over: Partial<ScheduledPost> = {}, cut: Partial<ReelCutView> | null = null): ScheduledItem => ({
  post: { id, draftId: `d-${id}`, status: "queued", scheduledFor, format: "reel", ...over },
  cut: cut as ReelCutView | null,
  offGrid: null,
});
const refs = (list: { ref: string }[] | undefined) => (list ?? []).map((e) => e.ref);

describe("planEntryLanes", () => {
  it("orders planned and scheduled entries of one day and lane together by time", () => {
    const lanes = planEntryLanes(
      [planned("late", "2027-01-10", "17:00"), planned("early", "2027-01-10", "08:00")],
      [item("p1", at(10, 11, 30))],
    );
    expect(refs(lanes.get("2027-01-10")?.feed)).toEqual(["early", scheduledRef("p1"), "late"]);
    expect(lanes.get("2027-01-10")?.feed[1]).toMatchObject({ kind: "scheduled", time: "11:30", mark: "grid" });
  });

  it("puts a scheduled post on its local day, just before and after midnight", () => {
    const lanes = planEntryLanes([], [item("night", at(10, 23, 59)), item("morning", at(11, 0, 0))]);
    expect(refs(lanes.get("2027-01-10")?.feed)).toEqual([scheduledRef("night")]);
    expect(refs(lanes.get("2027-01-11")?.feed)).toEqual([scheduledRef("morning")]);
    expect(localTimeOf(at(11, 0, 5))).toBe("00:05");
  });

  it("sends a trial to the Trial lane, from the cut or the draft, and everything else to Feed", () => {
    const lanes = planEntryLanes([], [
      item("cut-trial", at(10, 9), {}, { kind: "video", trial: "manual" }),
      item("draft-trial", at(10, 10), { metaJson: { trialReel: "auto" } }),
      item("carousel", at(10, 11), { format: "carousel" }),
      item("story", at(10, 12), { format: "story" }),
      item("reels-only", at(10, 13), { metaJson: { reelsOnly: true } }),
    ]);
    const day = lanes.get("2027-01-10");
    expect(refs(day?.trial)).toEqual([scheduledRef("cut-trial"), scheduledRef("draft-trial")]);
    expect(refs(day?.feed)).toEqual([scheduledRef("carousel"), scheduledRef("story"), scheduledRef("reels-only")]);
  });

  it("gives the days in use, so the timeline reaches the last scheduled post", () => {
    const lanes = planEntryLanes([planned("a", "2027-01-05", "11:00", "trial-manual")], [item("p1", at(20, 9))]);
    const days = spanDays([...lanes.keys()], "2027-01-04", { after: 7, emptyDays: 3 });
    expect(days[0]?.date).toBe("2027-01-04");
    expect(days.at(-1)?.date).toBe("2027-01-27");
  });
});
