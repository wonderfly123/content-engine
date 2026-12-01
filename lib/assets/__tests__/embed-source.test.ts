import { describe, expect, it } from "vitest";
import { EMBED_SOURCE_MAX, embedSourceFor, hashSource } from "../embed";
import { parseVocabulary } from "../tag-vocabulary";

const base = { label: "Sunset toast", description: "Guests raise glasses at dusk.", tags: ["Known Fest", "2026-07", "cheers", "crowd", "my own tag"], section: "events", aiJson: null };
const event = { name: "Known Fest", client: "Known Freedom", eventType: "festival", notes: "Coconut water bar by the pool." };
const vocabulary = parseVocabulary({ version: 1, groups: { moments: ["cheers", "pouring"], people: ["crowd"] } });

describe("embedSourceFor", () => {
  it("is the title, the sentence, the event, the event's notes and the fixed-list tags, one per line", () => {
    expect(embedSourceFor(base, event, vocabulary)).toBe(
      ["Sunset toast", "Guests raise glasses at dusk.", "Event: Known Fest (Known Freedom, festival)", "Coconut water bar by the pool.", "cheers, crowd"].join("\n"),
    );
  });

  it("writes the shot attributes as words and leaves out values that say nothing", () => {
    const ai = { shotType: "close", motion: "handheld", setting: "outdoor", people: "small_group", timeOfDay: "golden_hour" };
    expect(embedSourceFor({ ...base, tags: [], aiJson: ai }, null)).toContain("close-up, handheld, outdoor, small group, golden hour");
    expect(embedSourceFor({ ...base, tags: [], aiJson: { shotType: "other", motion: null, setting: "unclear", people: "none", timeOfDay: "day" } }, null)).toContain("no one, day");
  });

  it("without a vocabulary every tag but the event's name counts; with one, typed tags and the month are left out", () => {
    expect(embedSourceFor(base, event)).toContain("2026-07, cheers, crowd, my own tag");
    expect(embedSourceFor(base, event, vocabulary)).not.toContain("my own tag");
    expect(embedSourceFor(base, event, vocabulary)).not.toContain("2026-07");
  });

  it("says Finished video for a finished edit, but not for a Posted asset", () => {
    expect(embedSourceFor({ ...base, section: "finished_edits" }, null).split("\n")).toContain("Finished video");
    expect(embedSourceFor({ ...base, section: "finished_edits", source: "imported_from_post" }, null)).not.toContain("Finished video");
  });

  it("leaves out what is missing: no description, no event, no client", () => {
    expect(embedSourceFor({ ...base, description: null, tags: [] }, null)).toBe("Sunset toast");
    expect(embedSourceFor({ ...base, tags: [] }, { name: "Known Fest", client: null, eventType: null, notes: null })).toBe("Sunset toast\nGuests raise glasses at dusk.\nEvent: Known Fest");
    expect(embedSourceFor({ ...base, label: "", description: null, tags: [] }, null)).toBe("");
  });

  it("is capped", () => {
    const out = embedSourceFor({ ...base, description: "x".repeat(5000) }, event, vocabulary);
    expect(out).toHaveLength(EMBED_SOURCE_MAX);
    expect(out.startsWith("Sunset toast\nxxx")).toBe(true);
  });

  it("changes its hash exactly when the text changes", () => {
    const a = embedSourceFor(base, event, vocabulary);
    expect(hashSource(a)).toBe(hashSource(embedSourceFor({ ...base, tags: [...base.tags, "typed again"] }, event, vocabulary)));
    expect(hashSource(a)).not.toBe(hashSource(embedSourceFor({ ...base, label: "Sunset cheers" }, event, vocabulary)));
  });
});
