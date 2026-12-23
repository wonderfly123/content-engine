import { describe, expect, it } from "vitest";
import { eventOptions, groupShown, isGroupOpen, optionsFor, panelHides, splitTagSections, stickOpen, tagSectionsFor } from "@/components/assets/facet-options";

const c = (value: string, count: number) => ({ value, count });
const ev = (id: string, count: number, month = "2026-05") => ({ id, name: id, month, client: null, eventType: null, usageRights: null, count });

describe("optionsFor", () => {
  const available = [c("iphone", 5), c("pro_camera", 3), c("unknown", 2)];
  it("lists every unfiltered option in vocabulary order; options the other filters rule out get 0", () => {
    expect(optionsFor(["iphone", "pro_camera", "unknown"], available, [c("iphone", 2)], [])).toEqual([
      { value: "iphone", count: 2 }, { value: "pro_camera", count: 0 }, { value: "unknown", count: 0 },
    ]);
  });
  it("leaves out vocabulary values that do not exist in the library, and keeps selected strays", () => {
    expect(optionsFor(["square", "iphone"], [c("iphone", 1)], [], ["gone"])).toEqual([{ value: "iphone", count: 0 }, { value: "gone", count: 0 }]);
  });
  it("puts values outside the vocabulary after it", () => {
    expect(optionsFor(["b"], [c("a", 1), c("b", 1)], [c("a", 1), c("b", 1)], []).map((o) => o.value)).toEqual(["b", "a"]);
  });
});

describe("group rules", () => {
  it("a group shows with 2+ unfiltered options or a selection", () => {
    expect(groupShown([c("a", 1)], 0)).toBe(false);
    expect(groupShown([c("a", 1), c("b", 1)], 0)).toBe(true);
    expect(groupShown([c("a", 1)], 1)).toBe(true);
    expect(groupShown(undefined, 0)).toBe(false);
  });
  it("open follows the person's choice, else the selection", () => {
    expect(isGroupOpen(undefined, 0)).toBe(false);
    expect(isGroupOpen(undefined, 2)).toBe(true);
    expect(isGroupOpen(true, 0)).toBe(true);
    expect(isGroupOpen(false, 2)).toBe(false);
  });
  it("a group with a selection stays open once the selection is gone; same object when nothing changes", () => {
    const next = stickOpen({}, { source: 1, tags: 0 });
    expect(next).toEqual({ source: true });
    expect(stickOpen(next, { source: 0 })).toBe(next);
    expect(isGroupOpen(next.source, 0)).toBe(true);
    expect(stickOpen({ source: false }, { source: 1 })).toEqual({ source: false });
  });
});

describe("eventOptions", () => {
  it("lists the unfiltered events with current counts, 0 when ruled out, and keeps a selected unknown id", () => {
    const out = eventOptions([ev("a", 4), ev("b", 2)], [ev("a", 1)], ["zzz"]);
    expect(out.map((e) => [e.id, e.count])).toEqual([["a", 1], ["b", 0], ["zzz", 0]]);
  });
});

describe("tagSectionsFor", () => {
  const available = { tags: [c("booth", 3), c("bar", 2)], tagGroups: [{ group: "place", tags: [c("booth", 3), c("bar", 2)] }] };
  it("keeps the grouped list, counts from the current facet, dimmed zeros listed", () => {
    expect(tagSectionsFor(available, [c("booth", 1)], [], "")).toEqual([{ title: "Place", tags: [{ value: "booth", count: 1 }, { value: "bar", count: 0 }] }]);
  });
  it("searches, and shows a selected tag outside the list first", () => {
    expect(tagSectionsFor(available, [], ["old"], "")[0]).toEqual({ title: "Selected", tags: [{ value: "old", count: 0 }] });
    expect(tagSectionsFor(available, [], [], "ba").map((s) => s.tags.map((t) => t.value))).toEqual([["bar"]]);
  });
  it("falls back to a flat list without groups", () => {
    expect(tagSectionsFor({ tags: [c("x", 1)] }, [c("x", 1)], [], "")).toEqual([{ title: "", tags: [{ value: "x", count: 1 }] }]);
  });
});

describe("panelHides", () => {
  const panel = { hide: ["event" as const, "date" as const], sections: {} };
  it("hides a listed group unless something in it is selected", () => {
    expect(panelHides(panel, "event", 0)).toBe(true);
    expect(panelHides(panel, "event", 1)).toBe(false);
    expect(panelHides(panel, "client", 0)).toBe(false);
  });
  it("hides nothing without a panel", () => {
    expect(panelHides(null, "event", 0)).toBe(false);
    expect(panelHides(undefined, "date", 0)).toBe(false);
  });
});

describe("splitTagSections", () => {
  const available = {
    tags: [c("squat", 4), c("turf", 3), c("coach", 2), c("row", 1)],
    tagGroups: [{ group: "exercise", tags: [c("squat", 4), c("row", 1)] }, { group: "place", tags: [c("turf", 3)] }, { group: "people", tags: [c("coach", 2)] }],
  };
  const current = [c("squat", 2), c("turf", 1)];
  const sections = { place: "Where", exercise: "Exercise type", energy: "Energy" };

  it("makes a section per listed group in the order given, with titles, current counts and its own selected count", () => {
    const out = splitTagSections(available, current, ["squat", "row", "coach"], "", sections);
    expect(out.sections).toEqual([
      { id: "tag:place", title: "Where", tags: [{ value: "turf", count: 1 }], selected: 0 },
      { id: "tag:exercise", title: "Exercise type", tags: [{ value: "squat", count: 2 }, { value: "row", count: 0 }], selected: 2 },
    ]);
  });
  it("leaves the unlisted groups and selected stray tags in Tags", () => {
    const out = splitTagSections(available, current, ["squat", "old"], "", sections);
    expect(out.rest).toEqual([{ title: "Selected", tags: [{ value: "old", count: 0 }] }, { title: "People", tags: [{ value: "coach", count: 0 }] }]);
    expect(out.restSelected).toBe(1);
    expect(out.restSize).toBe(1);
    expect(out.hasRest).toBe(true);
  });
  it("has no Tags group when nothing is left, and a search that matches nothing does not remove it", () => {
    const all = { ...sections, people: "Who" };
    expect(splitTagSections(available, current, ["squat"], "", all)).toMatchObject({ rest: [], restSelected: 0, hasRest: false });
    expect(splitTagSections(available, current, [], "zzz", sections)).toMatchObject({ rest: [], hasRest: true });
  });
  it("without sections gives exactly the old result", () => {
    for (const selected of [[], ["squat", "old"]]) {
      for (const none of [undefined, {}]) {
        expect(splitTagSections(available, current, selected, "", none)).toEqual({ sections: [], rest: tagSectionsFor(available, current, selected, ""), restSelected: selected.length, restSize: 4, hasRest: true });
      }
    }
    expect(splitTagSections({ tags: [c("a", 1)] }, [], [], "", undefined).hasRest).toBe(false);
  });
});
