/**
 * A brand's default text colour (brands.settings_json `textColor`): the fallback order for opening text and captions is
 * the colour stored on the cut, then the brand's default, then yellow.
 */
import { describe, expect, it, vi } from "vitest";
import { captionStyleOf, resolveCaptions } from "@/lib/reels/captions";
import { cutText } from "@/lib/reels/cloud-clips";
import { jobText } from "@/lib/reels/render-job";
import { brandTextColor, hookStyleOf, textPalette, DEFAULT_HOOK_STYLE, HOUSE_PALETTE } from "@/lib/reels/text-style";
import { checkUploadCaptions } from "@/lib/reels/upload-text";

vi.mock("server-only", () => ({}));
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});

const A = "11111111-1111-4111-8111-111111111111";
const white = textPalette("windandsea", "white");
const shots = [{ assetId: A, in: 0, dur: 10, speed: 1 }];
const captions = (color?: string) => ({ on: true, lines: [{ assetId: A, from: 1, to: 2, text: "Hi" }], style: { y: 70, size: 6, width: 88, ...(color ? { color } : {}) } as never });

describe("the brand's default text colour", () => {
  it("reads only a palette name from the settings", () => {
    expect(brandTextColor({ textColor: "white" })).toBe("white");
    for (const bad of ["#FFFFFF", "White", "red", "", 1, null, undefined]) expect(brandTextColor({ textColor: bad }), String(bad)).toBeUndefined();
    expect(brandTextColor(null)).toBeUndefined();
    expect(brandTextColor({})).toBeUndefined();
  });

  it("makes the palette fallback the brand's colour; no or a bad default keeps yellow", () => {
    expect(white.fallback).toBe("white");
    expect(white.colors).toBe(HOUSE_PALETTE.colors);
    expect(textPalette("x")).toBe(HOUSE_PALETTE);
    expect(textPalette("x", "yellow")).toBe(HOUSE_PALETTE);
    expect(textPalette("x", "pink")).toBe(HOUSE_PALETTE);
    expect(textPalette("x", null)).toBe(HOUSE_PALETTE);
  });

  it("opening text: cut colour, then brand default, then yellow", () => {
    expect(hookStyleOf({ hookColor: "black" }, white).color).toBe("black");
    expect(hookStyleOf({}, white).color).toBe("white");
    expect(hookStyleOf({ hookColor: "pink" }, white).color).toBe("white");
    expect(hookStyleOf({})).toEqual(DEFAULT_HOOK_STYLE);
    expect(hookStyleOf({}).color).toBe("yellow");
    // A cut that chose yellow keeps it on a white brand.
    expect(hookStyleOf({ hookColor: "yellow" }, white).color).toBe("yellow");
  });

  it("captions: style colour, then brand default, then yellow", () => {
    expect(captionStyleOf({ color: "black" }, white).color).toBe("black");
    expect(captionStyleOf({}, white).color).toBe("white");
    expect(captionStyleOf({}).color).toBe("yellow");
    expect(resolveCaptions(captions(), shots, white)?.color).toBe("white");
    expect(resolveCaptions(captions("black"), shots, white)?.color).toBe("black");
    expect(resolveCaptions(captions(), shots)?.color).toBe("yellow");
  });

  it("an MCP upload's captions_style without a colour gets the brand's, a given one wins", () => {
    const list = [{ assetId: A, in: 0, dur: 10, speed: 1 }];
    const lines = [{ asset_id: A, from: 1, to: 2, text: "Hi" }];
    expect(checkUploadCaptions(lines, undefined, list, white).style.color).toBe("white");
    expect(checkUploadCaptions(lines, {}, list, white).style.color).toBe("white");
    expect(checkUploadCaptions(lines, { color: "black" }, list, white).style.color).toBe("black");
    expect(checkUploadCaptions(lines, undefined, list).style.color).toBe("yellow");
  });

  it("the render gets the brand's colour by hex, because the worker's own default is yellow", () => {
    const style = hookStyleOf({}, white);
    const text = cutText("Hi", { seconds: 3, x: 50, y: 20 }, style);
    expect(text.color).toBe("white");
    expect(jobText(text).color).toBe("#FFFFFF");
    // Yellow stays implicit, so a job for a brand without a default is exactly what it was.
    expect(jobText(cutText("Hi", { seconds: 3, x: 50, y: 20 }, hookStyleOf({}))).color).toBeUndefined();
  });
});
