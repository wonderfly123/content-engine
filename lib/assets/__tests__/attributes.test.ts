import { describe, expect, it } from "vitest";
import type { AssetAiMeta } from "@/lib/db/types";
import { applyAttributeEdits, ATTRIBUTES, attributeTag, currentAttributeTags, keepEditedAttributes, MOTIONS, PEOPLE, SETTINGS, SHOT_TYPES, TIMES_OF_DAY } from "../attributes";
import { buildRecordSchema, buildTags } from "../tagging";
import { updateAssetRequestSchema } from "../types";

const meta = (over: Partial<AssetAiMeta> = {}): AssetAiMeta => ({ v: 1, model: "m", inputTokens: 1, outputTokens: 1, costUsd: 0, looked: "photo", aiTags: ["pouring", "wide"], shotType: "wide", setting: "indoor", people: "crowd", timeOfDay: "day", ...over });

describe("the attribute lists are the tagging tool's own", () => {
  it("are exactly the enums in the record schema, so the page can only choose what the AI could", () => {
    const props = (buildRecordSchema(true).properties ?? {}) as Record<string, { enum?: string[] }>;
    expect(props.shot_type.enum).toEqual([...SHOT_TYPES]);
    expect(props.motion.enum).toEqual([...MOTIONS]);
    expect(props.setting.enum).toEqual([...SETTINGS]);
    expect(props.people.enum).toEqual([...PEOPLE]);
    expect(props.time_of_day.enum).toEqual([...TIMES_OF_DAY]);
  });
  it("have a human label for every value", () => {
    for (const def of Object.values(ATTRIBUTES)) for (const v of def.values) expect(def.names[v], v).toBeTruthy();
  });
});

describe("attribute tags", () => {
  it("are what the tagger writes: nothing for other, unclear or no one", () => {
    expect([attributeTag("shotType", "wide"), attributeTag("shotType", "other"), attributeTag("setting", "unclear"), attributeTag("people", "none"), attributeTag("people", "small_group"), attributeTag("timeOfDay", "golden_hour"), attributeTag("motion", "handheld"), attributeTag("motion", null)]).toEqual(["wide", null, null, null, "small group", "golden hour", "handheld", null]);
  });
  it("match buildTags for every value", () => {
    const base = { title: "t", caption: "c", tags: [], suggestedTags: [], shotType: "other", motion: null, setting: "unclear", people: null, timeOfDay: "unclear", facesVisible: "true", useCases: [], agentNotes: "", notes: [] } as never;
    for (const v of SHOT_TYPES) expect(buildTags([], { ...(base as object), shotType: v } as never)).toEqual(attributeTag("shotType", v) ? [attributeTag("shotType", v)] : []);
    for (const v of PEOPLE) expect(buildTags([], { ...(base as object), people: v } as never)).toEqual(attributeTag("people", v) ? [attributeTag("people", v)] : []);
    for (const v of TIMES_OF_DAY) expect(buildTags([], { ...(base as object), timeOfDay: v } as never)).toEqual(attributeTag("timeOfDay", v) ? [attributeTag("timeOfDay", v)] : []);
  });
  it("list the tags that stand for the current values", () => {
    expect(currentAttributeTags(meta())).toEqual(["wide", "indoor", "crowd", "day"]);
  });
});

describe("changing an attribute", () => {
  it("swaps its old tag for the new one and writes the value into ai_json, marked as the person's", () => {
    const out = applyAttributeEdits(["Tarte", "2026-02", "pouring", "wide", "indoor", "crowd", "day"], meta(), { shotType: "close" });
    expect(out.tags).toEqual(["Tarte", "2026-02", "pouring", "indoor", "crowd", "day", "close"]);
    expect(out.aiJson).toMatchObject({ shotType: "close", editedFields: ["shotType"], setting: "indoor" });
  });
  it("Not set (null) takes the value and its tag away; a value with no tag adds none", () => {
    expect(applyAttributeEdits(["a", "indoor"], meta(), { setting: null }).tags).toEqual(["a"]);
    const unclear = applyAttributeEdits(["a", "indoor"], meta(), { setting: "unclear" });
    expect(unclear.tags).toEqual(["a"]);
    expect(unclear.aiJson.setting).toBe("unclear");
  });
  it("handles several at once and leaves the event lead and other tags alone", () => {
    const out = applyAttributeEdits(["Day Party", "2026-02", "wide", "night"], meta({ timeOfDay: "night" }), { shotType: "detail", timeOfDay: "golden_hour" });
    expect(out.tags).toEqual(["Day Party", "2026-02", "detail", "golden hour"]);
    expect(out.aiJson.editedFields).toEqual(["shotType", "timeOfDay"]);
  });
  it("works on an asset the AI never described, and does not mutate its input", () => {
    const tags = ["Tarte", "merch"];
    const out = applyAttributeEdits(tags, null, { people: "one" });
    expect(out.tags).toEqual(["Tarte", "merch", "one person"]);
    expect(out.aiJson).toMatchObject({ model: "manual", aiTags: [], people: "one", editedFields: ["people"] });
    expect(tags).toEqual(["Tarte", "merch"]);
  });
  it("keeps the hand-set values over a fresh answer", () => {
    const ai = meta({ shotType: "close", editedFields: ["shotType"] });
    expect(keepEditedAttributes(ai, { shotType: "wide", setting: "outdoor" })).toEqual({ shotType: "close", setting: "outdoor" });
    expect(keepEditedAttributes(null, { shotType: "wide" })).toEqual({ shotType: "wide" });
  });
});

describe("the PATCH body", () => {
  it("accepts the AI's values, null for Not set, and the source and section lists", () => {
    expect(updateAssetRequestSchema.safeParse({ shotType: "wide", motion: null, setting: "indoor", people: "small_group", timeOfDay: "golden_hour", captureSource: "unknown", section: "brand_kit" }).success).toBe(true);
  });
  it.each([[{ shotType: "huge" }], [{ people: "two" }], [{ timeOfDay: "noon" }], [{ motion: "zoom" }], [{ setting: "space" }], [{ captureSource: "android" }], [{ section: "misc" }]])("rejects %j", (body) => {
    expect(updateAssetRequestSchema.safeParse(body).success).toBe(false);
  });
});
