import { describe, expect, it } from "vitest";
import { checkCollaborators, splitCollaborators } from "@/lib/publishing/collaborators";

describe("checkCollaborators", () => {
  it("cleans names: trim, no leading @, lowercase", () => {
    expect(checkCollaborators([" @Jordan.M ", "WINDANDSEA_co"])).toEqual({ ok: true, names: ["jordan.m", "windandsea_co"] });
  });

  it("drops blanks and repeats", () => {
    expect(checkCollaborators(["", "  ", "@a", "A", "b", "@@b"])).toEqual({ ok: true, names: ["a", "b"] });
  });

  it("an empty or missing list is fine", () => {
    expect(checkCollaborators([])).toEqual({ ok: true, names: [] });
    expect(checkCollaborators(undefined)).toEqual({ ok: true, names: [] });
    expect(checkCollaborators(null)).toEqual({ ok: true, names: [] });
  });

  it("refuses bad usernames in plain words", () => {
    for (const bad of ["has space!", "a-b", ".lead", "trail.", "x".repeat(31), "ünï", "@"]) {
      const r = checkCollaborators(bad === "@" ? ["@", "ok", "no way"] : [bad]);
      expect(r.ok).toBe(false);
    }
    const r = checkCollaborators(["bad name"]);
    expect(r).toMatchObject({ ok: false });
    expect(r.ok === false && r.problem).toMatch(/is not an Instagram username/);
  });

  it("allows 30 characters, periods and underscores in the middle", () => {
    expect(checkCollaborators(["a".repeat(30), "a.b_c", "_x_"]).ok).toBe(true);
  });

  it("allows at most 3, counted after cleaning", () => {
    expect(checkCollaborators(["a", "b", "c"]).ok).toBe(true);
    expect(checkCollaborators(["a", "A", "b", "c"]).ok).toBe(true);
    const r = checkCollaborators(["a", "b", "c", "d"]);
    expect(r).toMatchObject({ ok: false });
    expect(r.ok === false && r.problem).toMatch(/up to 3/);
  });
});

describe("splitCollaborators", () => {
  it("splits on commas, spaces and new lines", () => {
    expect(splitCollaborators("@a, b  c\nd;e")).toEqual(["@a", "b", "c", "d", "e"]);
    expect(splitCollaborators("")).toEqual([]);
  });
});
