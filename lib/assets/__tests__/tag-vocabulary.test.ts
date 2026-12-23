import { afterEach, describe, expect, it, vi } from "vitest";
import windandsea from "@/config/tagging/windandsea.json";
import wonderfly from "@/config/tagging/wonderfly.json";
import { applyBrandSpelling, buildSystemPrompt, PROMPT_VERSION, stripBrandName, TITLE_RULES, tagVersion } from "../tag-prompt";
import { DEFAULT_VOCABULARY, parseVocabulary, vocabularyFor, vocabularySlugs } from "../tag-vocabulary";
import { buildRecordSchema, costUsd, normaliseTag, parseRecord, tagAsset } from "../tagging";

const good = {
  title: "Pouring Fresh Coconuts",
  caption: "A bartender pours a drink into a coconut.",
  tags: ["pouring", "bartender", "branded coconut"],
  shot_type: "medium",
  setting: "outdoor",
  people: "small_group",
  time_of_day: "day",
  faces_visible: "partial",
  use_cases: ["social_post"],
  agent_notes: "",
};

describe("the Windandsea tag list", () => {
  const v = vocabularyFor("windandsea");

  it("is the tight list the owner chose: 20 lowercase terms in five groups, no synonyms", () => {
    expect(Object.keys(v.groups)).toEqual(["product", "look", "people", "action", "place"]);
    expect(v.terms.length).toBe(20);
    expect(new Set(v.terms).size).toBe(v.terms.length);
    for (const t of v.terms) expect(normaliseTag(t), t).toBe(t); // already in the stored form
  });

  it("has none of the filler or drifting words, and none of the fields that have their own place", () => {
    for (const filler of ["event", "outdoor", "luxury", "product", "activation", "staff member", "event staff", "branded merch", "branded merchandise", "coconut drink", "branded coconuts", "drinks"]) expect(v.has(filler), filler).toBe(false);
    for (const t of ["coconut", "pumpkin", "branded", "staff", "guest reaction", "handing to guest", "booth"]) expect(v.has(t), t).toBe(true);
    for (const gone of ["merch", "straw and umbrella garnish", "logo stamp", "crowd", "signage"]) expect(v.has(gone), gone).toBe(false);
  });

  it("is what the loader gives for the slug (any case), while another brand gets the generic default", () => {
    expect(vocabularyFor("Windandsea")).toBe(v);
    expect(vocabularyFor("someone-else")).toBe(DEFAULT_VOCABULARY);
    expect(vocabularyFor(null)).toBe(DEFAULT_VOCABULARY);
    expect(vocabularySlugs()).toContain("windandsea");
  });
});

describe("parseVocabulary", () => {
  it("reads groups of terms and fingerprints the list", () => {
    const a = parseVocabulary({ version: 1, groups: { place: ["booth", "bar"], people: ["staff"] } });
    expect(a.terms).toEqual(["booth", "bar", "staff"]);
    expect(a.has("bar")).toBe(true);
    expect(a.has("bars")).toBe(false);
    expect(parseVocabulary({ version: 1, groups: { place: ["booth", "bar"], people: ["staff"] } }).hash).toBe(a.hash);
    expect(parseVocabulary({ version: 1, groups: { place: ["booth"], people: ["staff"] } }).hash).not.toBe(a.hash);
  });

  it("refuses a bad file: wrong version, empty, odd terms, duplicates across groups", () => {
    expect(() => parseVocabulary({ version: 2, groups: { a: ["x1"] } })).toThrow();
    expect(() => parseVocabulary({ version: 1, groups: {} })).toThrow();
    expect(() => parseVocabulary({ version: 1, groups: { place: [] } })).toThrow();
    expect(() => parseVocabulary({ version: 1, groups: { place: ["Booth"] } })).toThrow(/lowercase/);
    expect(() => parseVocabulary({ version: 1, groups: { place: ["a"] } })).toThrow();
    expect(() => parseVocabulary({ version: 1, groups: { place: ["bar!"] } })).toThrow();
    expect(() => parseVocabulary({ version: 1, groups: { place: ["bar"], people: ["bar"] } })).toThrow(/twice/);
  });

  it("reads meanings, refuses one for an unknown term, and a changed meaning changes the hash", () => {
    const base = { version: 1, groups: { place: ["booth", "bar"] } };
    const a = parseVocabulary({ ...base, meanings: { bar: "Shot at a bar counter." } });
    expect(a.meaningOf("bar")).toBe("Shot at a bar counter.");
    expect(a.meaningOf("booth")).toBeNull();
    expect(a.meanings).toEqual({ bar: "Shot at a bar counter." });
    expect(() => parseVocabulary({ ...base, meanings: { pool: "A pool." } })).toThrow(/not a tag/);
    expect(parseVocabulary({ ...base, meanings: { bar: "Shot at a bar counter." } }).hash).toBe(a.hash);
    expect(parseVocabulary({ ...base, meanings: { bar: "Behind a bar counter." } }).hash).not.toBe(a.hash);
    expect(parseVocabulary(base).hash).not.toBe(a.hash);
    expect(tagVersion(parseVocabulary({ ...base, meanings: { bar: "Behind a bar counter." } }))).not.toBe(tagVersion(a));
  });

  it("reads the filter panel settings, null when absent, without changing the hash", () => {
    const base = { version: 1, groups: { place: ["booth", "bar"] } };
    const plain = parseVocabulary(base);
    const v = parseVocabulary({ ...base, panel: { hide: ["event", "date"], sections: { place: "Where" } } });
    expect(plain.panel).toBeNull();
    expect(v.panel).toEqual({ hide: ["event", "date"], sections: { place: "Where" } });
    expect(parseVocabulary({ ...base, panel: {} }).panel).toEqual({ hide: [], sections: {} });
    expect(v.hash).toBe(plain.hash);
    expect(tagVersion(v)).toBe(tagVersion(plain));
  });

  it("refuses a panel section for an unknown group and an unknown hide id", () => {
    const base = { version: 1, groups: { place: ["booth"] } };
    expect(() => parseVocabulary({ ...base, panel: { sections: { energy: "Energy" } } })).toThrow(/not a tag group/);
    expect(() => parseVocabulary({ ...base, panel: { sections: { toString: "X" } } })).toThrow(/not a tag group/);
    expect(() => parseVocabulary({ ...base, panel: { hide: ["tags"] } })).toThrow();
    expect(() => parseVocabulary({ ...base, panel: { hidden: ["event"] } })).toThrow();
  });

  it("Wonderfly has a section for every tag group; Windandsea keeps the standard panel", () => {
    const v = parseVocabulary(wonderfly);
    expect(Object.keys(v.panel!.sections)).toEqual(Object.keys(v.groups));
    expect(v.panel!.hide).toEqual(["event", "client", "eventType", "source", "rights", "date"]);
    expect(vocabularyFor("windandsea").panel).toBeNull();
  });

  it("the file on disk passes the same loader", () => {
    expect(() => parseVocabulary(windandsea)).not.toThrow();
  });
});

describe("tags are a fixed list: the schema and the parser both enforce it", () => {
  const v = vocabularyFor("windandsea");

  it("the tool schema makes tags an enum of the list, at most 8, with optional suggested_tags (max 3)", () => {
    const schema = buildRecordSchema(false, v) as { properties: Record<string, { items?: { enum?: string[] }; maxItems?: number }>; required: string[] };
    expect(schema.properties.tags.items?.enum).toEqual(v.terms);
    expect(schema.properties.tags.maxItems).toBe(8);
    expect(schema.properties.suggested_tags.maxItems).toBe(3);
    expect(schema.required).not.toContain("suggested_tags");
  });

  it("keeps listed terms (whatever the case) and drops everything else: plurals, synonyms, filler", () => {
    const r = parseRecord({ ...good, tags: ["Coconut", "coconuts", "staff member", "event staff", "merchandise", "event", "outdoor event", "luxury", "product", "staff", "bar", "bar"] }, false, v)!;
    expect(r.tags).toEqual(["coconut", "staff", "bar"]);
  });

  it("a record with no listed tag is valid (nothing fit)", () => {
    const r = parseRecord({ ...good, tags: ["drinks", "activation"] }, false, v)!;
    expect(r.tags).toEqual([]);
    expect(r.notes).toEqual([]);
  });

  it("caps at 8 tags", () => {
    const r = parseRecord({ ...good, tags: v.terms.slice(0, 15) }, false, v)!;
    expect(r.tags).toHaveLength(8);
  });

  it("suggested tags: short free text, normalised, deduped, max 3, never a listed term, kept apart from tags", () => {
    const r = parseRecord({ ...good, tags: ["booth"], suggested_tags: ["Coconut Cart", "coconut cart", "booth", "IMG_1234", "tiki bar", "fire dancer", "extra one"] }, false, v)!;
    expect(r.suggestedTags).toEqual(["coconut cart", "tiki bar", "fire dancer"]);
    expect(r.tags).toEqual(["booth"]);
    expect(parseRecord({ ...good, suggested_tags: "tiki" }, false, v)?.suggestedTags).toEqual([]);
  });
});

describe("the instructions", () => {
  const v = vocabularyFor("windandsea");
  const prompt = buildSystemPrompt("Windandsea Coconuts", v);

  it("lists every term of the brand's list, grouped, and no other tag words", () => {
    for (const t of v.terms) expect(prompt).toContain(t);
    expect(prompt).toContain("ONLY from this fixed list");
    expect(buildSystemPrompt("X", DEFAULT_VOCABULARY)).not.toContain("branded coconut");
  });

  it("prints each term's meaning, and the apply-only-when-clear rules", () => {
    for (const t of v.terms) expect(v.meaningOf(t), t).toBeTruthy();
    for (const t of v.terms) expect(prompt).toContain(`- ${t}: ${v.meaningOf(t)}`);
    expect(prompt).toContain("Apply a tag only when its meaning is clearly met");
    expect(prompt).toContain("When unsure, leave it off");
    expect(prompt).toContain("Most files get 2 to 4 tags; zero is acceptable");
    const bare = buildSystemPrompt("X", DEFAULT_VOCABULARY);
    expect(bare).toContain("product: product close-up | packaging");
    expect(bare).not.toContain("Apply a tag only when");
  });

  it("asks for no rating, and tells the model to keep the brand's own name out of the title", () => {
    for (const gone of ["USABILITY", "usability_score", "usability_breakdown", "hero shot", "Most event footage is a 3"]) expect(prompt).not.toContain(gone);
    expect(TITLE_RULES).toContain("must NOT contain the brand's own name");
    expect(TITLE_RULES).toContain("Partner and client names readable on signage are fine");
    expect(prompt).toContain(TITLE_RULES);
  });

  it("gives the brand's exact spelling and says not to copy another off signage", () => {
    expect(prompt).toContain('spelled exactly "Windandsea Coconuts"');
    expect(prompt).toContain("do not copy it");
    expect(buildSystemPrompt(null, v)).not.toContain("BRAND NAME");
  });

  it("the version changes with the list and the instructions", () => {
    expect(tagVersion(v)).toBe(`${PROMPT_VERSION}-${v.hash}`);
    expect(tagVersion(v)).not.toBe(tagVersion(DEFAULT_VOCABULARY));
  });
});

describe("applyBrandSpelling", () => {
  it("puts the brand's word back when the model copied a one-letter misspelling off signage", () => {
    expect(applyBrandSpelling("Windansea Coconuts Cart", "Windandsea Coconuts")).toBe("Windandsea Coconuts Cart");
    expect(applyBrandSpelling("WINDANDSEA cart and Windandsea's cup", "Windandsea Coconuts")).toBe("Windandsea cart and Windandsea's cup");
    expect(applyBrandSpelling("Windandsea Coconut Stand", "Windandsea Coconuts")).toBe("Windandsea Coconut Stand");
  });
  it("leaves other words, short brands and no brand alone", () => {
    expect(applyBrandSpelling("A sandy sea scene with windows", "Windandsea Coconuts")).toBe("A sandy sea scene with windows");
    expect(applyBrandSpelling("Sun Bum cart", "Sun Bum")).toBe("Sun Bum cart");
    expect(applyBrandSpelling("Windansea", null)).toBe("Windansea");
  });
});

describe("stripBrandName: the backstop for the title rule", () => {
  it("takes the brand's name out of a title, with or without Coconuts, and fixes the case of what is left", () => {
    expect(stripBrandName("Windandsea Booth Setup", "Windandsea Coconuts")).toBe("Booth Setup");
    expect(stripBrandName("Windandsea Coconuts Cart At Dusk", "Windandsea Coconuts")).toBe("Cart At Dusk");
    expect(stripBrandName("Pouring Windandsea's Coconuts", "Windandsea Coconuts")).toBe("Pouring Coconuts");
    expect(stripBrandName("Windansea Cart", "Windandsea Coconuts")).toBe("Cart"); // a misspelling off signage too
  });
  it("keeps partner names, titles without the brand, and a title that would be left empty", () => {
    expect(stripBrandName("Tarte Booth Sampling", "Windandsea Coconuts")).toBe("Tarte Booth Sampling");
    expect(stripBrandName("Windandsea", "Windandsea Coconuts")).toBe("Windandsea");
    expect(stripBrandName("Booth", null)).toBe("Booth");
  });
});

describe("the shared evidence rules for any brand", () => {
  it("name no Windandsea word for a brand on the generic list, and carry the brand's own name", () => {
    const prompt = buildSystemPrompt("Acme Drinks", DEFAULT_VOCABULARY);
    expect(prompt).toContain("EVIDENCE.");
    expect(prompt).toContain("Acme Drinks' product");
    expect(prompt).toContain("use the b-roll tag");
    expect(prompt).not.toMatch(/windandsea|coconut|pumpkin|\bcart\b|apron/i);
    expect(buildSystemPrompt(null, DEFAULT_VOCABULARY)).not.toMatch(/windandsea|coconut|pumpkin|\bcart\b|apron/i);
  });

  it("offers timelapse as a tag to every brand, never as a camera movement, and names the tag only when the list has it", () => {
    expect(DEFAULT_VOCABULARY.has("timelapse")).toBe(true);
    expect(vocabularyFor("windandsea").has("timelapse")).toBe(true);
    for (const v of [DEFAULT_VOCABULARY, vocabularyFor("windandsea")]) {
      const prompt = buildSystemPrompt("Acme", v);
      expect(prompt).toContain("The timelapse tag only when motion is visibly sped up");
      expect(prompt).toContain("camera movement is static, handheld, pan or tracking");
      expect(prompt).not.toMatch(/timelapse \(tag and camera movement\)/i);
    }
    const bare = parseVocabulary({ version: 1, groups: { place: ["bar"] } });
    const prompt = buildSystemPrompt("Acme", bare);
    expect(prompt).not.toMatch(/timelapse/i);
    expect(prompt).toContain("camera movement is static, handheld, pan or tracking");
    expect(buildRecordSchema(true, bare).properties).toMatchObject({ motion: { enum: expect.not.arrayContaining(["timelapse"]) } });
  });

  it("keeps the Windandsea specifics in its own tag meanings and changes the version", () => {
    const w = vocabularyFor("windandsea");
    expect(w.meaningOf("branded")).toMatch(/stamped/);
    expect(w.meaningOf("staff")).toMatch(/apron/);
    expect(w.has("b-roll")).toBe(true);
    expect(tagVersion(w)).not.toBe(tagVersion(DEFAULT_VOCABULARY));
  });
});

describe("the tagging model override", () => {
  const prev = process.env.ASSET_TAG_MODEL;
  afterEach(() => {
    if (prev === undefined) delete process.env.ASSET_TAG_MODEL;
    else process.env.ASSET_TAG_MODEL = prev;
  });

  it("leaves the version alone by default and changes it for another model", () => {
    delete process.env.ASSET_TAG_MODEL;
    const base = tagVersion(DEFAULT_VOCABULARY);
    expect(base).toBe(`${PROMPT_VERSION}-${DEFAULT_VOCABULARY.hash}`);
    process.env.ASSET_TAG_MODEL = "claude-sonnet-5-5";
    expect(tagVersion(DEFAULT_VOCABULARY)).toBe(`${base}-claude-sonnet-5-5`);
  });

  it("prices the chosen model, with the default's price kept", () => {
    expect(costUsd(1_000_000, 1_000_000)).toBe(6);
    expect(costUsd(1_000_000, 1_000_000, "claude-sonnet-5-5")).toBe(12);
    expect(costUsd(1_000_000, 1_000_000, "claude-fable-5-2")).toBe(48);
    expect(costUsd(1_000_000, 1_000_000, "claude-unknown-9")).toBe(48);
  });

  it("asks a newer model for the tool in words, not by forcing it", async () => {
    process.env.ASSET_TAG_MODEL = "claude-sonnet-5-5";
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ stop_reason: "end_turn", usage: {}, content: [] }), { status: 200 }));
    await tagAsset("k", { type: "base64", data: "AAAA" }, { brandName: "B", sheet: false }, false, { fetchImpl: fetchImpl as unknown as typeof fetch, allowRetry: () => false });
    const body = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.model).toBe("claude-sonnet-5-5");
    expect(body.tool_choice).toEqual({ type: "auto" });
    expect(body.max_tokens).toBeGreaterThan(1000);
    delete process.env.ASSET_TAG_MODEL;
    await tagAsset("k", { type: "base64", data: "AAAA" }, { brandName: "B", sheet: false }, false, { fetchImpl: fetchImpl as unknown as typeof fetch, allowRetry: () => false });
    const base = JSON.parse((fetchImpl.mock.calls[1] as unknown as [string, RequestInit])[1].body as string);
    expect(base.tool_choice).toEqual({ type: "tool", name: "record_asset" });
  });
});
