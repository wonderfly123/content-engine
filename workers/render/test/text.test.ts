/** The opening text: wrapping to the preview's width, line positions, and the drawtext filters. */
import { describe, expect, it } from "vitest";
import { HEIGHT, WIDTH } from "../src/plan.ts";
import {
  drawtextFilters, layoutText, TEXT_BASELINE_PX, TEXT_COLOR, TEXT_FONT_PX, TEXT_FRAME_HEIGHT, TEXT_FRAME_WIDTH, TEXT_LINE_PX, TEXT_MAX_WIDTH_PX, textWidth, wrapText, type ShotText,
} from "../src/text.ts";

describe("text geometry matches the preview's CSS", () => {
  it("is 7% of the width, line-height 1.25, max width 88%, in the render's frame", () => {
    expect(TEXT_FRAME_WIDTH).toBe(WIDTH);
    expect(TEXT_FRAME_HEIGHT).toBe(HEIGHT);
    expect(TEXT_FONT_PX).toBe(Math.round(WIDTH * 0.07));
    expect(TEXT_LINE_PX).toBe(Math.round(TEXT_FONT_PX * 1.25));
    expect(TEXT_MAX_WIDTH_PX).toBe(950);
    expect(TEXT_COLOR).toBe("0xE3A838");
  });
});

describe("wrapText", () => {
  it("measures with Helvetica Bold advance widths", () => {
    expect(textWidth("")).toBe(0);
    expect(textWidth("Hello")).toBeCloseTo(((722 + 556 + 278 + 278 + 611) * TEXT_FONT_PX) / 1000, 6);
    expect(textWidth(" ")).toBeCloseTo((278 * TEXT_FONT_PX) / 1000, 6);
    expect(textWidth("é")).toBe(textWidth("e")); // accented: its base letter
    expect(textWidth("\u{1F600}")).toBeCloseTo((600 * TEXT_FONT_PX) / 1000, 6); // unknown: the default
  });

  it("keeps a short text on one line", () => {
    expect(wrapText("Hello there")).toEqual(["Hello there"]);
  });

  it("wraps greedily at the words so no line is wider than the max width and the next word would not fit", () => {
    const value = "We poured the whole slab in one day and it nearly broke us";
    const lines = wrapText(value);
    expect(lines).toEqual(["We poured the whole slab", "in one day and it nearly", "broke us"]);
    expect(lines.join(" ")).toBe(value);
    lines.forEach((line, i) => {
      expect(textWidth(line)).toBeLessThanOrEqual(TEXT_MAX_WIDTH_PX);
      if (i + 1 < lines.length) expect(textWidth(`${line} ${lines[i + 1].split(" ")[0]}`)).toBeGreaterThan(TEXT_MAX_WIDTH_PX);
    });
  });

  it("breaks at every newline first, wrapping each paragraph on its own", () => {
    expect(wrapText("Day one\nof the build")).toEqual(["Day one", "of the build"]);
    expect(wrapText("a\n\n  b   c ")).toEqual(["a", "", "b c"]); // pre-line: an empty paragraph keeps its height, spaces collapse and trim
    const long = "We poured the whole slab in one day and it nearly broke us";
    expect(wrapText(`${long}\nend`)).toEqual([...wrapText(long), "end"]);
  });

  it("leaves a word wider than the line alone on its line", () => {
    const word = "Supercalifragilisticexpialidocious_Supercalifragilisticexpialidocious";
    expect(textWidth(word)).toBeGreaterThan(TEXT_MAX_WIDTH_PX);
    expect(wrapText(`${word} next`)).toEqual([word, "next"]);
    expect(wrapText(`hi ${word}`)).toEqual(["hi", word]);
  });

  it("keeps a run of wide letters on one line while it fits", () => {
    const fits = "WWWWWWWWWWWW"; // 12 x 944 x 76 / 1000 = 860.9
    expect(textWidth(fits)).toBeLessThan(TEXT_MAX_WIDTH_PX);
    expect(wrapText(fits)).toEqual([fits]);
  });
});

describe("layoutText", () => {
  it("centres the block of lines vertically on y% with the lines one line-height apart", () => {
    const l = layoutText({ value: "Day one\nof the build", seconds: 3, x: 50, y: 40 }, 10);
    const centre = 0.4 * HEIGHT; // 768
    expect(l.lines.map((x) => x.text)).toEqual(["Day one", "of the build"]);
    expect(l.lines[1].baseline - l.lines[0].baseline).toBe(TEXT_LINE_PX);
    expect(l.lines[0].baseline).toBe(Math.round(centre - TEXT_LINE_PX + TEXT_BASELINE_PX));
    expect(l.cx).toBe(540);
    expect(l.until).toBe(3);
  });

  it("puts one line's box around y, takes x as the centre column, and caps the time to the cut", () => {
    const l = layoutText({ value: "Hi", seconds: 8, x: 25, y: 5 }, 2.4);
    expect(l.lines).toEqual([{ text: "Hi", baseline: Math.round(0.05 * HEIGHT - TEXT_LINE_PX / 2 + TEXT_BASELINE_PX) }]);
    expect(l.cx).toBe(270);
    expect(l.until).toBe(2.4);
  });

  it("keeps an empty line's height but draws nothing for it", () => {
    const l = layoutText({ value: "a\n\nb", seconds: 3, x: 50, y: 50 }, 10);
    expect(l.lines.map((x) => x.text)).toEqual(["a", "b"]);
    expect(l.lines[1].baseline - l.lines[0].baseline).toBe(2 * TEXT_LINE_PX);
  });
});

describe("drawtextFilters", () => {
  const layout = layoutText({ value: "Day one\nof the build", seconds: 3, x: 50, y: 40 }, 10);
  const shot = (shotStart: number): ShotText => ({ layout, files: ["/w/text0.txt", "/w/text1.txt"], fontFile: "/fonts/Bold.otf", shotStart });

  it("draws each line with its own drawtext, from a file, centred on x, on its baseline, in the house colour", () => {
    const parts = drawtextFilters(shot(0)).split(",drawtext=");
    expect(parts).toHaveLength(2);
    expect(parts[0]).toBe(
      "drawtext=fontfile='/fonts/Bold.otf':textfile='/w/text0.txt':expansion=none:fontsize=76:fontcolor=0xE3A838:x=540-text_w/2:y=747-ascent:enable='lt(t,3.000)'",
    );
    expect(parts[1]).toContain("textfile='/w/text1.txt'");
    expect(parts[1]).toContain("y=842-ascent");
  });

  it("moves the window back by the shot's start and skips shots after the text", () => {
    expect(drawtextFilters(shot(2))).toContain("enable='lt(t,1.000)'");
    expect(drawtextFilters(shot(2.5))).toContain("enable='lt(t,0.500)'");
    expect(drawtextFilters(shot(3))).toBe("");
    expect(drawtextFilters(shot(7))).toBe("");
  });

  it("never puts the text itself in the filter string, and quotes paths", () => {
    const f = drawtextFilters(shot(0));
    expect(f).not.toMatch(/Day one|of the build/);
    const odd = drawtextFilters({ ...shot(0), files: ["/w/it's.txt", "/w/b.txt"] });
    expect(odd).toContain("textfile='/w/it'\\''s.txt'");
  });
});
