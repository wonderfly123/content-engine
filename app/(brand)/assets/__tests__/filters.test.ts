import { describe, it, expect } from "vitest";
import { DEFAULT_FILTERS, RIGHTS_LABEL, SECTION_LABEL, SOURCE_LABEL, activeFilterCount, labelOf, monthLabel, parseFilters, toApiParams, toUrlParams, toggle } from "../filters";

const parse = (qs: string) => parseFilters(new URLSearchParams(qs));

describe("asset library filters", () => {
  it("reads defaults from an empty query", () => {
    expect(parse("")).toEqual(DEFAULT_FILTERS);
  });

  it("round-trips through the URL", () => {
    const f = { ...DEFAULT_FILTERS, kind: "logo" as const, tags: ["toast", "sunset"], eventIds: ["3f2b8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b"], months: ["2025-11"], clients: ["Acme & Co"], eventTypes: ["wedding"], orientations: ["vertical"], sources: ["pro_camera"], rights: ["unset", "public"], picked: true, capturedFrom: "2025-01-02", capturedTo: "2025-02-03", search: "coconut bar", sort: "captured" as const };
    expect(parseFilters(toUrlParams(f))).toEqual(f);
  });

  it("drops invalid values instead of passing them on", () => {
    const f = parse("kind=hologram&sort=best&month=2025-13&month=2025-02&tag=&tag=%20a%20&tag=a");
    expect(f.kind).toBeNull();
    expect(f.sort).toBe("newest");
    expect(f.months).toEqual(["2025-02"]);
    expect(f.tags).toEqual(["a"]);
  });

  it("omits defaults from the URL", () => {
    expect(toUrlParams(DEFAULT_FILTERS).toString()).toBe("");
  });

  it("builds API parameters: brand, paging, facets, pending", () => {
    const p = toApiParams("b1", { ...DEFAULT_FILTERS, tags: ["a", "b"] }, { limit: 120, offset: 240, facets: true });
    expect(p.get("brandId")).toBe("b1");
    expect(p.get("pending")).toBeNull();
    expect(p.getAll("tag")).toEqual(["a", "b"]);
    expect(p.get("limit")).toBe("120");
    expect(p.get("offset")).toBe("240");
    expect(p.get("facets")).toBe("true");
    expect(toApiParams("b1", DEFAULT_FILTERS, { limit: 5, offset: 0 }).get("facets")).toBeNull();
  });

  it("toggles list values and counts active filters", () => {
    expect(toggle(["a"], "b")).toEqual(["a", "b"]);
    expect(toggle(["a", "b"], "a")).toEqual(["b"]);
    expect(activeFilterCount({ ...DEFAULT_FILTERS, kind: "image", tags: ["a", "b"], sort: "oldest", picked: true, finished: true })).toBe(5);
  });

  it("keeps only known vocabulary values and real ids", () => {
    const f = parse("eventType=wedding&eventType=rave&orientation=vertical&orientation=tilted&source=iphone&rights=unset&rights=nope&eventId=nope&eventId=3f2b8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b&picked=yes&capturedFrom=yesterday&capturedTo=2025-03-04&client=Acme");
    expect(f.eventTypes).toEqual(["wedding"]);
    expect(f.orientations).toEqual(["vertical"]);
    expect(f.sources).toEqual(["iphone"]);
    expect(f.rights).toEqual(["unset"]);
    expect(f.eventIds).toEqual(["3f2b8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b"]);
    expect(f.picked).toBe(false);
    expect(f.capturedFrom).toBe("");
    expect(f.capturedTo).toBe("2025-03-04");
    expect(f.clients).toEqual(["Acme"]);
  });

  it("sends the new filters to the API under the names it reads", () => {
    const p = toApiParams("b1", { ...DEFAULT_FILTERS, eventTypes: ["festival"], rights: ["unset"], picked: true, sort: "captured" }, { limit: 5, offset: 0 });
    expect(p.get("eventType")).toBe("festival");
    expect(p.get("rights")).toBe("unset");
    expect(p.get("picked")).toBe("true");
    expect(p.get("sort")).toBe("captured");
  });

  it("labels vocabularies, with a fallback", () => {
    expect(labelOf(SOURCE_LABEL, "pro_camera")).toBe("Pro camera");
    expect(labelOf(RIGHTS_LABEL, "unset")).toBe("Not set");
    expect(labelOf(SECTION_LABEL, "something_new")).toBe("something new");
    expect(labelOf(SECTION_LABEL, null)).toBe("");
  });

  it("labels months", () => {
    expect(monthLabel("2025-11")).toBe("Nov 2025");
    expect(monthLabel(null)).toBe("No date");
    expect(monthLabel("soon")).toBe("No date");
  });

  it("finished=1 is read from the URL, written back, counted and sent to the API; off by default", () => {
    expect(DEFAULT_FILTERS.finished).toBe(false);
    expect(parse("finished=1").finished).toBe(true);
    expect(parse("finished=0").finished).toBe(false);
    expect(parse("").finished).toBe(false);
    const f = { ...DEFAULT_FILTERS, finished: true };
    expect(toUrlParams(f).get("finished")).toBe("1");
    expect(toUrlParams(DEFAULT_FILTERS).has("finished")).toBe(false);
    expect(activeFilterCount(f)).toBe(1);
    expect(toApiParams("b1", f, { limit: 5, offset: 0 }).get("finished")).toBe("1");
  });

  it("carries the source clips of a finished video (assetId) and drops anything that is not an id", () => {
    const id = "3f2b8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b";
    const f = parse(`assetId=${id}&assetId=nope`);
    expect(f.assetIds).toEqual([id]);
    expect(parseFilters(toUrlParams(f))).toEqual(f);
  });

  it("labels the named sections Finished and Brand kit (the default has no label)", () => {
    expect(SECTION_LABEL).toEqual({ finished_edits: "Finished", brand_kit: "Brand kit" });
  });

  it("needsTagging=1 is read from the URL, written back, counted as a filter and sent to the API", () => {
    expect(parse("needsTagging=1").needsTagging).toBe(true);
    expect(parse("needsTagging=0").needsTagging).toBe(false);
    expect(DEFAULT_FILTERS.needsTagging).toBe(false);
    const f = { ...DEFAULT_FILTERS, needsTagging: true };
    expect(toUrlParams(f).get("needsTagging")).toBe("1");
    expect(toUrlParams(DEFAULT_FILTERS).has("needsTagging")).toBe(false);
    expect(activeFilterCount(f)).toBe(1);
    expect(toApiParams("b1", f, { limit: 5, offset: 0 }).get("needsTagging")).toBe("1");
  });

  it("person=<id> (a People card's link) is read, written back, counted and sent to the API; anything not an id is dropped", () => {
    const id = "3f2b8a52-1c3d-4e5f-8a9b-0c1d2e3f4a5b";
    const f = parse(`person=${id}&person=not-an-id`);
    expect(f.personIds).toEqual([id]);
    expect(toUrlParams(f).getAll("person")).toEqual([id]);
    expect(activeFilterCount(f)).toBe(1);
    expect(toApiParams("b1", f, { limit: 5, offset: 0 }).getAll("person")).toEqual([id]);
  });
});
