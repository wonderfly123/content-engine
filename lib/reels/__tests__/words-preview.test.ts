/** What Review and edit draws over the video, so words are never seen twice (lib/reels/words-preview.ts). */
import { describe, expect, it } from "vitest";
import { WORDS_AFTER_ACCEPT, draftCaptions, draftText, wordsPreview } from "../words-preview";

const STYLE = { size: 7, color: "yellow", width: 88 };
const PLACE = { seconds: 3, x: 50, y: 20 };
const windows = [{ line: 0, from: 0.2, to: 1.4 }];
const captionsOf = (on: boolean, words = "We poured it") => draftCaptions(windows, { on, style: { y: 70, size: 6, color: "yellow", width: 88 }, texts: [words] });
const video = { videoText: draftText("Day one", PLACE, STYLE, 6), videoCaptions: captionsOf(true) };
const same = { text: draftText("Day one", PLACE, STYLE, 6), captions: captionsOf(true), ...video, playable: true };

describe("wordsPreview", () => {
  it("plays the plain video, with ghost boxes, while the choices equal what is in it", () => {
    expect(wordsPreview(same)).toEqual({ live: false, hookInVideo: true, hookGhost: true, captionsGhost: true, note: null });
  });

  it("draws the words over a video that has none", () => {
    expect(wordsPreview({ ...same, videoText: null, videoCaptions: null })).toEqual({ live: false, hookInVideo: false, hookGhost: false, captionsGhost: false, note: null });
  });

  it.each([
    ["other words", { text: draftText("Day two", PLACE, STYLE, 6) }],
    ["moved", { text: draftText("Day one", { ...PLACE, y: 60 }, STYLE, 6) }],
    ["restyled", { text: draftText("Day one", PLACE, { ...STYLE, color: "white" }, 6) }],
    ["no text", { text: null }],
    ["other captions", { captions: captionsOf(true, "We built it") }],
    ["captions off", { captions: captionsOf(false) }],
  ])("plays the library footage, drawing the new words, after %s", (_label, change) => {
    expect(wordsPreview({ ...same, ...change })).toMatchObject({ live: true, hookGhost: false, captionsGhost: false, note: null });
  });

  it("draws nothing over the old words while the footage is not ready, and says when they will be there", () => {
    expect(wordsPreview({ ...same, text: draftText("Day two", PLACE, STYLE, 6), playable: false })).toMatchObject({ live: false, hookGhost: true, captionsGhost: true, note: WORDS_AFTER_ACCEPT });
  });
});
