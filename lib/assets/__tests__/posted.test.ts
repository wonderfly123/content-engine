import { describe, expect, it } from "vitest";
import { canChangeSection, isFinishedAsset, isPostedAsset } from "../posted";

describe("posted and finished", () => {
  it("posted is derived from the source", () => {
    expect(isPostedAsset({ source: "imported_from_post" })).toBe(true);
    expect(isPostedAsset({ source: "uploaded", section: "finished_edits" })).toBe(false);
  });
  it("a posted asset is never finished, whatever its section", () => {
    expect(isFinishedAsset({ source: "uploaded", section: "finished_edits" })).toBe(true);
    expect(isFinishedAsset({ source: "imported_from_post", section: "finished_edits" })).toBe(false);
  });
  it("the section of a posted asset, logo or graphic is left alone", () => {
    expect(canChangeSection({ source: "uploaded", kind: "video" })).toBe(true);
    expect(canChangeSection({ source: "imported_from_post", kind: "video" })).toBe(false);
    expect(canChangeSection({ source: "uploaded", kind: "logo" })).toBe(false);
    expect(canChangeSection({ source: "uploaded", kind: "graphic" })).toBe(false);
  });
});
