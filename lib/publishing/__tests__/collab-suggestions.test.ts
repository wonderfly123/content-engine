import { describe, expect, it } from "vitest";
import { autofill, buildSuggestions, parseHandles, type SuggestionEvent, type SuggestionPerson } from "../collab-suggestions";

const ev = (name: string, handles: string[], clipCount: number, client: string | null = null): SuggestionEvent => ({ name, client, instagramHandles: handles, clipCount });
const person = (name: string, handle: string | null, clipCount: number, seconds = 0): SuggestionPerson => ({ name, instagramHandle: handle, clipCount, seconds });

describe("buildSuggestions", () => {
  it("puts the client first inside an event and keeps the saved order", () => {
    const out = buildSuggestions([ev("Gala", ["client", "venue", "planner"], 3)], []);
    expect(out).toEqual([
      { handle: "client", reason: "Client · Gala" },
      { handle: "venue", reason: "Gala" },
      { handle: "planner", reason: "Gala" },
    ]);
  });

  it("orders events by how many of the cut's clips come from them, most first (ties keep their order)", () => {
    const out = buildSuggestions([ev("A", ["a"], 1), ev("B", ["b"], 5), ev("C", ["c"], 1)], []);
    expect(out.map((s) => s.handle)).toEqual(["b", "a", "c"]);
  });

  it("puts people after every event account, the most on screen first", () => {
    const out = buildSuggestions([ev("A", ["a"], 1)], [person("Low", "low", 1), person("High", "high", 4), person("Same count, longer", "long", 1, 30)]);
    expect(out.map((s) => s.handle)).toEqual(["a", "high", "long", "low"]);
    expect(out[1].reason).toBe("On screen · High");
  });

  it("skips people without a handle and invalid handles", () => {
    const out = buildSuggestions([ev("A", ["ok", "bad handle", ".bad", "x".repeat(31)], 1)], [person("None", null, 9), person("Blank", "  ", 9), person("Bad", "no way!", 9), person("Good", "@Good.One", 1)]);
    expect(out.map((s) => s.handle)).toEqual(["ok", "good.one"]);
  });

  it("drops repeats and keeps the first place", () => {
    const out = buildSuggestions([ev("A", ["same", "x"], 2), ev("B", ["x", "SAME"], 1)], [person("P", "same", 5)]);
    expect(out.map((s) => s.handle)).toEqual(["same", "x"]);
    expect(out[0].reason).toBe("Client · A");
  });

  it("is empty with nothing to go on", () => {
    expect(buildSuggestions([], [])).toEqual([]);
  });
});

describe("autofill", () => {
  const s = ["a", "b", "c", "d"].map((handle) => ({ handle, reason: "r" }));
  it("fills the first 3 when nobody has chosen yet", () => {
    expect(autofill(undefined, s)).toEqual(["a", "b", "c"]);
    expect(autofill(null, s)).toEqual(["a", "b", "c"]);
  });
  it("never overwrites an empty list (a choice of none)", () => {
    expect(autofill([], s)).toEqual([]);
  });
  it("never overwrites a chosen list", () => {
    expect(autofill(["mine"], s)).toEqual(["mine"]);
  });
  it("fills fewer when there are fewer suggestions", () => {
    expect(autofill(undefined, s.slice(0, 1))).toEqual(["a"]);
    expect(autofill(undefined, [])).toEqual([]);
  });
});

describe("parseHandles (event and person fields)", () => {
  it("cleans @, case, and separators, keeping the order", () => {
    expect(parseHandles("@Foo.Bar, baz_1  QUX\nzed")).toEqual({ ok: true, handles: ["foo.bar", "baz_1", "qux", "zed"] });
  });
  it("drops duplicates and blanks", () => {
    expect(parseHandles("@a, A, , @a")).toEqual({ ok: true, handles: ["a"] });
    expect(parseHandles("")).toEqual({ ok: true, handles: [] });
    expect(parseHandles(null)).toEqual({ ok: true, handles: [] });
  });
  it("rejects a trailing or leading period, too long, and odd characters in plain words", () => {
    for (const bad of ["foo.", ".foo", "x".repeat(31), "foo-bar", "http://x.com/y", "fo$o"]) {
      const r = parseHandles(bad);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.problem).toContain("is not an Instagram username");
    }
  });
  it("accepts exactly 30 characters", () => {
    expect(parseHandles("a".repeat(30))).toEqual({ ok: true, handles: ["a".repeat(30)] });
  });
  it("takes a list too and enforces the maximum", () => {
    expect(parseHandles(["@A", "b"])).toEqual({ ok: true, handles: ["a", "b"] });
    expect(parseHandles("a b", 1)).toEqual({ ok: false, problem: "Add up to 1 accounts." });
  });
});
