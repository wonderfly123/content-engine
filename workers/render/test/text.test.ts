/**
 * The opening text and captions: wrapping to the preview's width at every size, line positions, colours, and the
 * drawtext filters. Also pins the app's copy of the wrapping (lib/reels/text-layout.ts, what the preview draws) to this
 * one: both must break every text at the same words at every size.
 */
import { describe, expect, it } from "vitest";
import * as app from "@/lib/reels/text-layout";
import { HOUSE_PALETTE } from "@/lib/reels/text-style";
import { DEFAULT_CAPTION_STYLE } from "@/lib/reels/captions";
import { HEIGHT, WIDTH } from "../src/plan.ts";
import {
  CAPTION_DEFAULT_SIZE_PCT, CAPTION_DEFAULT_Y, drawtextColor, drawtextFilters, fontPxOf, layoutCaption, layoutText, TEXT_BASELINE_PX, TEXT_COLOR, TEXT_DEFAULT_COLOR, TEXT_DEFAULT_WIDTH_PCT, TEXT_FONT_PX, TEXT_FRAME_HEIGHT,
  TEXT_FRAME_WIDTH, TEXT_LINE_PX, TEXT_MAX_SIZE_PCT, TEXT_MAX_WIDTH_PCT, TEXT_MAX_WIDTH_PX, TEXT_MIN_SIZE_PCT, TEXT_MIN_WIDTH_PCT, textWidth, widthPxOf, wrapText, type ShotText,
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

describe("size and colour", () => {
  it("turns a size in percent of the width into whole pixels, 7% being today's 76 px", () => {
    expect(fontPxOf(7)).toBe(76);
    expect(fontPxOf(3)).toBe(32);
    expect(fontPxOf(14)).toBe(151);
    expect(fontPxOf(9.5)).toBe(103);
  });

  it("lays out a larger white text with bigger lines, wrapped at the same 88% width", () => {
    const l = layoutText({ value: "We poured the whole slab in one day", seconds: 3, x: 50, y: 40, sizePct: 12, color: "#FFFFFF" }, 10);
    expect(l.fontPx).toBe(130);
    expect(l.color).toBe("0xFFFFFF");
    expect(l.lines.map((x) => x.text)).toEqual(wrapText("We poured the whole slab in one day", 130));
    expect(l.lines.length).toBeGreaterThan(wrapText("We poured the whole slab in one day").length);
    expect(l.lines[1].baseline - l.lines[0].baseline).toBe(163); // round(130 * 1.25)
    for (const line of l.lines) expect(textWidth(line.text, 130)).toBeLessThanOrEqual(TEXT_MAX_WIDTH_PX);
  });

  it("draws the default text exactly as before (76 px, house yellow)", () => {
    const before = layoutText({ value: "Day one", seconds: 3, x: 50, y: 40 }, 10);
    const explicit = layoutText({ value: "Day one", seconds: 3, x: 50, y: 40, sizePct: 7, color: "#E3A838" }, 10);
    expect(explicit).toEqual(before);
    expect(before).toMatchObject({ fontPx: 76, color: "0xE3A838", from: 0 });
  });

  it("writes drawtext colours as 0xRRGGBB", () => {
    expect(drawtextColor("#e3a838")).toBe("0xE3A838");
    expect(drawtextColor(TEXT_DEFAULT_COLOR)).toBe(TEXT_COLOR);
  });

  it("uses the same defaults and palette hexes as the app", () => {
    expect(TEXT_MIN_SIZE_PCT).toBe(3);
    expect(TEXT_MAX_SIZE_PCT).toBe(14);
    expect(HOUSE_PALETTE.colors.find((c) => c.name === HOUSE_PALETTE.fallback)?.hex).toBe(TEXT_DEFAULT_COLOR);
    for (const c of HOUSE_PALETTE.colors) expect(c.hex).toMatch(/^#[0-9A-F]{6}$/);
    expect(DEFAULT_CAPTION_STYLE).toMatchObject({ y: CAPTION_DEFAULT_Y, size: CAPTION_DEFAULT_SIZE_PCT });
  });
});

describe("captions", () => {
  const style = { y: 75, sizePct: 6, color: "#111111" };

  it("centres each line across the frame at the captions' y, for its own window, capped to the cut", () => {
    const l = layoutCaption({ from: 2, to: 4.5, text: "Hello there" }, style, 4);
    expect(l).toMatchObject({ cx: 540, from: 2, until: 4, fontPx: 65, color: "0x111111" });
    expect(l.lines).toEqual([{ text: "Hello there", baseline: Math.round(0.75 * HEIGHT - 81 / 2 + Math.round((65 * 74) / 76)) }]);
  });

  it("wraps a long line to 88% of the width", () => {
    const text = "So we got here at five in the morning and the concrete truck was already waiting";
    const l = layoutCaption({ from: 0, to: 3, text }, style, 10);
    expect(l.lines.length).toBeGreaterThan(1);
    expect(l.lines.map((x) => x.text).join(" ")).toBe(text);
  });

  it("is in the shot's own time: open-ended before, a window inside, nothing outside", () => {
    const layout = layoutCaption({ from: 5, to: 6, text: "x" }, style, 30);
    const at = (shotStart: number, shotSeconds?: number) => drawtextFilters({ layout, files: ["/w/c.txt"], fontFile: "/f.otf", shotStart, shotSeconds });
    expect(at(4, 3)).toContain("enable='gte(t,1.000)*lt(t,2.000)'");
    expect(at(5.5, 3)).toContain("enable='lt(t,0.500)'");
    expect(at(6, 3)).toBe("");
    expect(at(2, 3)).toBe(""); // the shot ends at 5, as the line starts
    expect(at(2)).toContain("gte(t,3.000)"); // without the shot's length it cannot tell, so it is drawn with its window
  });
});

describe("line width", () => {
  const value = "We poured the whole slab in one day and it nearly broke us";

  it("turns a width in percent of the frame into whole pixels, 88% being today's 950 px", () => {
    expect(widthPxOf(88)).toBe(950);
    expect(widthPxOf(30)).toBe(324);
    expect(widthPxOf(95)).toBe(1026);
    expect([TEXT_DEFAULT_WIDTH_PCT, TEXT_MIN_WIDTH_PCT, TEXT_MAX_WIDTH_PCT]).toEqual([88, 30, 95]);
  });

  it("wraps at a narrower width into more, shorter lines, each within that width", () => {
    const wide = wrapText(value, TEXT_FONT_PX);
    const narrow = wrapText(value, TEXT_FONT_PX, widthPxOf(45));
    expect(narrow.length).toBeGreaterThan(wide.length);
    for (const line of narrow) expect(textWidth(line)).toBeLessThanOrEqual(widthPxOf(45));
    expect(narrow.join(" ")).toBe(value);
    expect(wrapText(value, TEXT_FONT_PX, widthPxOf(95)).length).toBeLessThanOrEqual(wide.length);
  });

  it("lays out the opening text and a caption at their own width, and 88 when absent is exactly as before", () => {
    const base = { value, seconds: 3, x: 50, y: 40 };
    expect(layoutText({ ...base, widthPct: 88 }, 10)).toEqual(layoutText(base, 10));
    const narrow = layoutText({ ...base, widthPct: 40 }, 10);
    expect(narrow.lines.map((l) => l.text)).toEqual(wrapText(value, TEXT_FONT_PX, widthPxOf(40)));
    expect(narrow.lines.length).toBeGreaterThan(layoutText(base, 10).lines.length);
    const style = { y: 70, sizePct: 6, color: "#E3A838" };
    const line = { from: 0, to: 2, text: value };
    expect(layoutCaption(line, { ...style, widthPct: 88 }, 10)).toEqual(layoutCaption(line, style, 10));
    expect(layoutCaption(line, { ...style, widthPct: 35 }, 10).lines.length).toBeGreaterThan(layoutCaption(line, style, 10).lines.length);
  });
});

describe("text that ffmpeg could misread never reaches a filter string", () => {
  const tricky = ["It's 100% done: yes, really", "back\\slash \\n not a break", "a,b;c[d]e{f}", "'quoted' \"double\"", "emoji \u{1F525}\u{1F600} ok", "%{pts} %{localtime}", "Day one\nof the build"];

  it("keeps each wrapped line whole in its file and out of the filter, whatever it holds", () => {
    for (const value of tricky) {
      const layout = layoutText({ value, seconds: 3, x: 50, y: 50 }, 10);
      const files = layout.lines.map((_, i) => `/w/t${i}.txt`);
      const f = drawtextFilters({ layout, files, fontFile: "/fonts/Nimbus Sans: Bold's.otf", shotStart: 0 });
      for (const line of layout.lines) if (line.text.length > 2) expect(f, value).not.toContain(line.text);
      expect(f.match(/drawtext=/g)).toHaveLength(layout.lines.length);
      expect(f).toContain("expansion=none");
      // The font path is quoted: its colon, space and quote cannot end the option.
      expect(f).toContain("fontfile='/fonts/Nimbus Sans: Bold'\\''s.otf'");
      // The lines put back together are the words of the text (line breaks become line ends).
      expect(layout.lines.map((l) => l.text).join(" ")).toBe(value.split("\n").map((p) => p.split(/[ \t]+/).filter(Boolean).join(" ")).filter(Boolean).join(" "));
    }
  });

  it("measures an emoji as one unknown character, not two halves", () => {
    expect(textWidth("\u{1F525}")).toBe(textWidth("\u{1F600}"));
    expect(wrapText("\u{1F525}")).toEqual(["\u{1F525}"]);
  });
});

describe("the app's copy of the wrapping (lib/reels/text-layout.ts)", () => {
  const texts = [
    "Hello",
    "We poured the whole slab in one day and it nearly broke us",
    "Day one\nof the build",
    "a\n\n  b   c ",
    "WWWWWWWWWWWW WWWWWWWWWWWW W",
    "Supercalifragilisticexpialidocious_Supercalifragilisticexpialidocious next",
    "Café – “quoted” — and… more ‘words’ here to wrap across a few lines at most sizes",
    "emoji \u{1F525} and 100% done: it's ready, finally",
    "So we got here at five in the morning and the concrete truck was already waiting for us at the gate",
  ];
  const sizes = Array.from({ length: (14 - 3) * 2 + 1 }, (_, i) => 3 + i / 2).concat([6.3, 7.1, 9.9, 13.7]);

  it("has the same frame, width and size rounding", () => {
    expect(app.TEXT_FRAME_WIDTH).toBe(TEXT_FRAME_WIDTH);
    expect(app.TEXT_FRAME_HEIGHT).toBe(TEXT_FRAME_HEIGHT);
    expect(app.TEXT_MAX_WIDTH_PX).toBe(TEXT_MAX_WIDTH_PX);
    for (const size of sizes) expect(app.fontPxOf(size)).toBe(fontPxOf(size));
  });

  it("has the same line widths", () => {
    expect([app.TEXT_DEFAULT_WIDTH_PCT, app.TEXT_MIN_WIDTH_PCT, app.TEXT_MAX_WIDTH_PCT]).toEqual([TEXT_DEFAULT_WIDTH_PCT, TEXT_MIN_WIDTH_PCT, TEXT_MAX_WIDTH_PCT]);
    for (let w = 30; w <= 95; w += 0.5) expect(app.widthPxOf(w)).toBe(widthPxOf(w));
  });

  it("wraps every text exactly as the render does at every width, for several sizes", () => {
    const widths = [30, 35, 42.5, 50, 61, 70, 75.5, 88, 90, 95];
    for (const size of [3, 5, 6, 7, 9.5, 12, 14]) {
      const px = fontPxOf(size);
      for (const w of widths) {
        for (const t of texts) expect(app.wrapText(t, px, app.widthPxOf(w)), `${size}% at ${w}% ${t}`).toEqual(wrapText(t, px, widthPxOf(w)));
        expect(app.previewLayout(texts[8], size, w).lines, `${size}% at ${w}%`).toEqual(layoutText({ value: texts[8], seconds: 3, x: 50, y: 50, sizePct: size, widthPct: w }, 10).lines.map((l) => l.text));
        expect(app.previewLayout(texts[8], size, w).lines).toEqual(layoutCaption({ from: 0, to: 1, text: texts[8] }, { y: 70, sizePct: size, widthPct: w, color: "#E3A838" }, 10).lines.map((l) => l.text));
      }
    }
  });

  it("wraps every text exactly as the render does, at every size from 3 to 14", () => {
    for (const size of sizes) {
      const px = fontPxOf(size);
      for (const t of texts) {
        expect(app.wrapText(t, px), `${size}% ${t}`).toEqual(wrapText(t, px));
        expect(app.textWidth(t, px)).toBe(textWidth(t, px));
      }
      expect(app.previewLayout(texts[1], size).lines).toEqual(layoutText({ value: texts[1], seconds: 3, x: 50, y: 50, sizePct: size }, 10).lines.map((l) => l.text));
    }
  });
});
