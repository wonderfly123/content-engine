import { describe, expect, it } from "vitest";
import { isProblem, previewText } from "@/lib/alerts/kinds";
import { commentTarget, focusStep, withoutComment } from "../focus";

const ID = "1b9c2f10-7d4e-4c8a-9a51-2b3c4d5e6f70";

describe("following a link to a comment", () => {
  it("takes only a reply id", () => {
    expect(commentTarget(ID.toUpperCase())).toBe(ID);
    for (const bad of [null, "", "abc", `${ID}x`, "../bulk"]) expect(commentTarget(bad)).toBeNull();
  });

  it("shows it when loaded, asks once when not", () => {
    expect(focusStep(ID, undefined, null)).toBe("wait");
    expect(focusStep(ID, [ID], null)).toBe("show");
    expect(focusStep(ID, ["x"], null)).toBe("load");
    expect(focusStep(ID, ["x"], ID)).toBe("wait");
  });

  it("drops only its own parameter", () => {
    expect(withoutComment(`comment=${ID}`)).toBe("/comments");
    expect(withoutComment(`brand=alpha&comment=${ID}`)).toBe("/comments?brand=alpha");
  });
});

describe("alert kinds", () => {
  it("treats only known failures as problems", () => {
    expect(isProblem("post_failed")).toBe(true);
    expect(isProblem("comments_waiting")).toBe(false);
    expect(isProblem("something_new")).toBe(false);
  });

  it("shortens a comment to one line without cutting an emoji", () => {
    expect(previewText("  love\n\nthis  ")).toBe("love this");
    const long = previewText("🥥".repeat(200));
    expect(Array.from(long)).toHaveLength(120);
    expect(long.endsWith("🥥…")).toBe(true);
  });
});
