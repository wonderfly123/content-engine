import { describe, expect, it } from "vitest";
import type { AssetAiMeta } from "@/lib/db/types";
import { joinTags, splitTags } from "../detail-tags";

const terms = new Set(["pouring", "booth", "merch", "crowd"]);
const ai = { shotType: "wide", setting: "indoor", people: "crowd" } as AssetAiMeta;

describe("the asset page's tags", () => {
  const tags = ["Tarte", "2026-02", "pouring", "booth", "wide", "indoor", "crowd", "old free tag"];
  it("splits into event lead, shot dropdown tags, picks from the list and the rest", () => {
    expect(splitTags(tags, { name: "Tarte", month: "2026-02" }, ai, terms)).toEqual({ lead: ["Tarte", "2026-02"], attr: ["wide", "indoor", "crowd"], picked: ["pouring", "booth"], other: ["old free tag"] });
  });
  it("puts the event and its month first when saving, and keeps the dropdown tags", () => {
    const s = splitTags(tags, { name: "tarte", month: "2026-02" }, ai, terms);
    expect(joinTags({ ...s, picked: ["booth", "merch"], other: [] })).toEqual(["Tarte", "2026-02", "booth", "merch", "wide", "indoor", "crowd"]);
  });
  it("shows a crowd tag as the People dropdown's, not as a pick, while People is Crowd", () => {
    expect(splitTags(["crowd"], {}, ai, terms).picked).toEqual([]);
    expect(splitTags(["crowd"], {}, { people: "one" } as AssetAiMeta, terms).picked).toEqual(["crowd"]);
  });
  it("does not treat tags as the event when the asset has none", () => {
    expect(splitTags(["pouring"], { name: null, month: null }, null, terms)).toEqual({ lead: [], attr: [], picked: ["pouring"], other: [] });
  });
  it("lists a timelapse tag as a pick the person can remove, even when the stored camera is the legacy timelapse", () => {
    const legacy = { motion: "timelapse" } as AssetAiMeta;
    const t = new Set(["pouring", "timelapse"]);
    expect(splitTags(["timelapse", "static"], {}, legacy, t)).toEqual({ lead: [], attr: ["static"], picked: ["timelapse"], other: [] });
    expect(splitTags(["timelapse"], {}, { motion: "static" } as AssetAiMeta, t).picked).toEqual(["timelapse"]);
  });
});
