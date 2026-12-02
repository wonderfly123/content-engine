import { describe, expect, it } from "vitest";
import type { AssetAiMeta } from "@/lib/db/types";
import { countSuggested } from "../suggested-tags";
import { ownTags, planRetag, retagColumns, tagEventOf, type RetagRow } from "../retag";
import { tagVersion } from "../tag-prompt";
import { parseRecord, tagColumns } from "../tagging";
import { vocabularyFor } from "../tag-vocabulary";
import { parseArgs } from "@/lib/library-import/args";

const v = vocabularyFor("windandsea");
const record = (over: Record<string, unknown> = {}) =>
  parseRecord(
    {
      title: "New Title", caption: "A new sentence.", tags: ["bar", "booth"], suggested_tags: ["tiki bar"], shot_type: "medium", setting: "outdoor", people: "small_group", time_of_day: "day", faces_visible: "true",
      use_cases: [], usability_breakdown: { sharpness: 3, exposure: 3, composition: 3, brand_suitability: 3 }, usability_status: "usable_internal", usability_score: 3, agent_notes: "", ...over,
    },
    false,
    v,
  )!;
const usage = { inputTokens: 1, outputTokens: 1, costUsd: 0.00001 };

const tagged = (over: Partial<RetagRow> = {}, ai: Partial<AssetAiMeta> | null = {}): RetagRow => {
  const old = parseRecord({ title: "Old Title", caption: "Old sentence.", tags: ["bar"], shot_type: "wide", setting: "outdoor", people: "crowd", time_of_day: "day", faces_visible: "true", use_cases: [], usability_breakdown: { sharpness: 5, exposure: 5, composition: 4, brand_suitability: 5 }, usability_status: "usable_marketing", usability_score: 5, agent_notes: "" }, false, v)!;
  const cols = tagColumns(old, usage, { sheet: false, fallbackLabel: "x", tags: ["Tarte", "2026-02", "branded coconuts", "wide"], vocabulary: v });
  const aiJson = ai === null ? null : ({ ...cols.aiJson, aiTags: ["branded coconuts", "wide"], promptVersion: "old", ...ai } as AssetAiMeta);
  return { id: "a", kind: "image", label: "Old Title", description: "Old sentence.", tags: ["Tarte", "2026-02", "branded coconuts", "wide"], usabilityStatus: "usable_marketing", usabilityScore: 5, aiJson, sourcePath: "2026-02 Tarte/photos/a.jpg", eventName: "Tarte", eventMonth: "2026-02", ...over };
};

describe("retagColumns", () => {
  it("replaces the AI's words, keeps the event first, and never names picked_at, the event or its facts", () => {
    const set = retagColumns(tagged(), record(), usage, { vocabulary: v, sheet: false });
    expect(set).toMatchObject({ label: "New Title", description: "A new sentence.", usabilityStatus: null, usabilityScore: null, describeStatus: "done" }); // a rating from before is cleared: the AI no longer rates
    expect(set.tags).toEqual(["Tarte", "2026-02", "bar", "booth", "medium", "outdoor", "small group", "day"]); // the old drifting tag is gone
    expect(Object.keys(set).sort()).toEqual(["aiJson", "describeError", "describeStatus", "description", "label", "taggedAt", "tags", "usabilityScore", "usabilityStatus"]);
    for (const never of ["pickedAt", "eventId", "client", "eventType", "usageRights", "eventName"]) expect(set).not.toHaveProperty(never);
    expect((set.aiJson as AssetAiMeta).suggestedTags).toEqual(["tiki bar"]);
    expect((set.aiJson as AssetAiMeta).promptVersion).toBe(tagVersion(v));
    expect(set.tags as string[]).not.toContain("tiki bar"); // suggestions never become tags
  });

  it("keeps tags a person added, after the AI's", () => {
    const row = tagged({ tags: ["Tarte", "2026-02", "branded coconuts", "wide", "my favourite", "Dana's wedding"] });
    expect((retagColumns(row, record(), usage, { vocabulary: v, sheet: false }).tags as string[]).slice(-2)).toEqual(["my favourite", "Dana's wedding"]);
  });

  it("does not overwrite a title, sentence or verdict a person changed since the AI wrote them", () => {
    const set = retagColumns(tagged({ label: "Hero shot at the bar", description: "My own caption", usabilityStatus: "not_usable", usabilityScore: 2 }, { usabilityStatus: "usable_marketing", usabilityScore: 5 }), record(), usage, { vocabulary: v, sheet: false });
    expect(set).not.toHaveProperty("label");
    expect(set).not.toHaveProperty("description");
    expect(set).not.toHaveProperty("usabilityStatus");
    expect(set).not.toHaveProperty("usabilityScore");
    expect(set).toHaveProperty("tags");
    // The snapshot of what the AI wrote moves on, so the hand edit stays protected next time.
    expect((set.aiJson as AssetAiMeta).title).toBe("New Title");
  });

  it("treats the event-name placeholder as unedited, and a legacy asset (no record of the AI's words) as the AI's", () => {
    expect(retagColumns(tagged({ label: "Tarte" }), record(), usage, { vocabulary: v, sheet: false }).label).toBe("New Title");
    const legacy = tagged({}, { aiTags: undefined });
    const set = retagColumns(legacy, record(), usage, { vocabulary: v, sheet: false });
    expect(set).toMatchObject({ label: "New Title", usabilityScore: null });
    expect(set.tags).toEqual(["Tarte", "2026-02", "bar", "booth", "medium", "outdoor", "small group", "day"]);
  });
});

describe("a failed asset tagged again keeps the person's tags", () => {
  // An upload with the batch tag "merch" whose first tagging failed: no AI record at all, only the event lead and "merch".
  const failed = (): RetagRow => ({ id: "f", kind: "image", label: "Tarte", description: null, tags: ["Tarte", "2026-02", "merch"], usabilityStatus: null, usabilityScore: null, aiJson: null, sourcePath: "app-upload/f/IMG_1.HEIC", eventName: "Tarte", eventMonth: "2026-02" });

  it("retagColumns keeps the tag, after the AI's, and remembers it as the person's", () => {
    const set = retagColumns(failed(), record(), usage, { vocabulary: v, sheet: false });
    expect(set.tags).toEqual(["Tarte", "2026-02", "bar", "booth", "medium", "outdoor", "small group", "day", "merch"]);
    expect((set.aiJson as AssetAiMeta).userTags).toEqual(["merch"]);
  });

  it("keeps it through a second tagging, even when the AI now gives the same word", () => {
    const first = retagColumns(failed(), record(), usage, { vocabulary: v, sheet: false });
    const row: RetagRow = { ...failed(), aiJson: first.aiJson as AssetAiMeta, tags: first.tags as string[], label: "New Title", description: "A new sentence." };
    const again = retagColumns(row, record({ tags: ["merch", "booth"] }), usage, { vocabulary: v, sheet: false });
    expect(again.tags).toContain("merch");
    expect(retagColumns({ ...row, aiJson: again.aiJson as AssetAiMeta, tags: again.tags as string[] }, record({ tags: ["booth"] }), usage, { vocabulary: v, sheet: false }).tags).toContain("merch");
  });

  it("keeps tags chosen on the asset page (userTags) and shot attributes set by hand (editedFields)", () => {
    const row = tagged({ tags: ["Tarte", "2026-02", "branded coconuts", "bar", "close", "indoor"] }, { aiTags: ["branded coconuts", "bar", "wide"], userTags: ["bar"], shotType: "close", setting: "indoor", editedFields: ["shotType", "setting"] });
    const set = retagColumns(row, record({ tags: ["booth"], shot_type: "wide", setting: "outdoor" }), usage, { vocabulary: v, sheet: false });
    const ai = set.aiJson as AssetAiMeta;
    expect(set.tags).toEqual(["Tarte", "2026-02", "booth", "close", "indoor", "small group", "day", "bar"]);
    expect([ai.shotType, ai.setting, ai.people]).toEqual(["close", "indoor", "small_group"]);
    expect(ai.editedFields).toEqual(["shotType", "setting"]);
    expect(ai.userTags).toEqual(["bar"]);
  });
});

describe("ownTags", () => {
  it("is what is neither the event lead nor the AI's", () => {
    expect(ownTags(["E", "2026-01", "a", "mine"], ["E", "2026-01"], { aiTags: ["a"] } as AssetAiMeta)).toEqual(["mine"]);
    // The AI never described it (tagging failed): none of its tags are the AI's, so all of them are the person's.
    expect(ownTags(["E", "a", "b"], ["E"], null)).toEqual(["a", "b"]);
    // Described before the AI's tags were recorded: all the AI's.
    expect(ownTags(["E", "a", "b"], ["E"], { model: "x" } as AssetAiMeta)).toEqual([]);
  });

  it("keeps a tag the person chose even when the AI gave the same one, and never an attribute tag", () => {
    const ai = { aiTags: ["bar", "wide"], userTags: ["bar"], shotType: "wide" } as unknown as AssetAiMeta;
    expect(ownTags(["E", "bar", "wide", "mine"], ["E"], ai)).toEqual(["bar", "mine"]);
  });
});

describe("planRetag", () => {
  const rows: RetagRow[] = [
    tagged({ id: "1", sourcePath: "2026-02 B/a.jpg" }),
    tagged({ id: "2", sourcePath: "2026-02 A/a.jpg" }),
    tagged({ id: "3", sourcePath: "2025-01 Old/a.jpg" }),
    tagged({ id: "4", sourcePath: "2026-03 C/a.mov", kind: "video" }),
    tagged({ id: "5", sourcePath: "2026-04 D/logo.svg", kind: "logo" }),
    tagged({ id: "6", sourcePath: "2026-05 E/a.jpg" }, { promptVersion: tagVersion(v) }),
    tagged({ id: "7", sourcePath: null }),
  ];

  it("takes the imported photos and videos in path order, within the prefix", () => {
    const p = planRetag(rows, { vocabulary: v, onlyPrefix: "2026-" });
    expect(p.todo.map((r) => r.id)).toEqual(["2", "1", "4"]);
    expect(p.skipped).toEqual({ current: 1, not_selected: 2, no_picture: 1 });
  });

  it("skips what the current prompt and list already tagged, so a stopped run resumes where it stopped", () => {
    const current = rows.map((r) => (["2", "1"].includes(r.id) ? { ...r, aiJson: { ...r.aiJson!, promptVersion: tagVersion(v) } } : r));
    expect(planRetag(current, { vocabulary: v, onlyPrefix: "2026-" }).todo.map((r) => r.id)).toEqual(["4"]);
  });

  it("re-tags when the list changes (a new term makes every earlier tagging stale)", () => {
    const other = vocabularyFor("someone-else");
    expect(planRetag(rows, { vocabulary: other, onlyPrefix: "2026-" }).todo.map((r) => r.id)).toEqual(["2", "1", "4", "6"]);
  });

  it("--limit applies after the skips", () => {
    expect(planRetag(rows, { vocabulary: v, onlyPrefix: "2026-", limit: 2 }).todo.map((r) => r.id)).toEqual(["2", "1"]);
  });
});

describe("--retag on the command line", () => {
  it("needs no folder, and takes the prefix, limit and ceiling", () => {
    const r = parseArgs(["--brand", "windandsea", "--retag", "--only-prefix", "2026-", "--limit", "20", "--max-cost", "1", "--execute"]);
    expect(r).toMatchObject({ ok: true, args: { retag: true, execute: true, limit: 20, onlyPrefix: "2026-", maxCostUsd: 1, dir: "" } });
    expect(parseArgs(["--brand", "windandsea"])).toMatchObject({ ok: false });
    expect(parseArgs(["--brand", "b", "--dir", "/x"])).toMatchObject({ ok: true, args: { retag: false } });
  });
});

describe("countSuggested", () => {
  it("counts each suggestion once per asset, most common first", () => {
    const ai = (t?: string[]) => ({ aiJson: { suggestedTags: t } as AssetAiMeta });
    expect(countSuggested([ai(["tiki bar", "fire dancer"]), ai(["tiki bar", "tiki bar"]), ai(["fire dancer"]), ai(["a"]), ai(), { aiJson: null }], 3)).toEqual([
      { tag: "fire dancer", count: 2 },
      { tag: "tiki bar", count: 2 },
      { tag: "a", count: 1 },
    ]);
  });
});

describe("a finished video tagged after it was filed", () => {
  const finishedFrom = { key: "cloud:j:c", origin: "cloud" as const, clipCount: 3 };
  const filed = (): RetagRow => ({
    id: "f1", kind: "video", label: "Cut title", description: null, tags: ["crowd", "serving"], usabilityStatus: null, usabilityScore: null,
    aiJson: { finishedFrom, userTags: ["crowd", "serving"] } as unknown as AssetAiMeta, sourcePath: "finished/cloud:j:c", eventName: "Holiday Market", eventMonth: "2026-12", section: "finished_edits",
  });

  it("keeps the inherited tags (the person's side), the link back to its clips, and drops the old finished-cut marker", () => {
    const row = { ...filed(), tags: ["finished-cut", "crowd", "serving"], aiJson: { finishedFrom } as unknown as AssetAiMeta };
    expect(ownTags(row.tags, ["Holiday Market", "2026-12"], row.aiJson)).toEqual(["crowd", "serving"]);
    const set = retagColumns(row, record(), usage, { vocabulary: v, sheet: true });
    expect(set.tags).toEqual(expect.arrayContaining(["Holiday Market", "2026-12", "crowd", "serving"]));
    expect(set.tags).not.toContain("finished-cut");
    expect(set.aiJson).toMatchObject({ finishedFrom, userTags: ["crowd", "serving"], title: "New Title", caption: "A new sentence." });
    expect(set.label).toBe("New Title");
  });

  it("is told about its event: name, client, type and notes", () => {
    expect(tagEventOf({ eventName: "Holiday Market", eventMonth: "2026-12", eventClient: "Acme", eventType: "corporate_event", eventNotes: "Cider." })).toEqual({ name: "Holiday Market", month: "2026-12", client: "Acme", eventType: "corporate_event", notes: "Cider." });
    expect(tagEventOf({ eventName: null, eventMonth: null })).toBeNull();
  });

  it("is planned for tagging again like any video (no special exclusion)", () => {
    const { todo } = planRetag([filed()], { vocabulary: v });
    expect(todo.map((r) => r.id)).toEqual(["f1"]);
  });
});
