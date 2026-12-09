import { describe, expect, it } from "vitest";
import { asksForVoiceOver, cutFromParams, humanizeJob, ownHookText, secondsLabel, soundLabel, withBrand, withCut } from "../cut-display";
import { keepInFrame, widestLinePct } from "../text-box";

describe("humanizeJob", () => {
  it("drops a trailing date and sentence-cases", () => {
    expect(humanizeJob("bloomingdales-christmas-hot-cocoa-12-5")).toBe("Bloomingdales christmas hot cocoa");
    expect(humanizeJob("sunset-market-2026-12-05")).toBe("Sunset market");
    expect(humanizeJob("sunset-market-20261205")).toBe("Sunset market");
  });
  it("keeps plain names and meaningful numbers", () => {
    expect(humanizeJob("windandsea")).toBe("Windandsea");
    expect(humanizeJob("top-10-spots")).toBe("Top 10 spots");
    expect(humanizeJob("build-2")).toBe("Build 2");
    expect(humanizeJob("12-5")).toBe("12 5");
  });
});

describe("secondsLabel", () => {
  it("rounds to whole seconds", () => {
    expect(secondsLabel(21.067)).toBe("21s");
    expect(secondsLabel(20.5)).toBe("21s");
    expect(secondsLabel(NaN)).toBe("0s");
  });
});

describe("ownHookText", () => {
  const options = ["Everything spins but him", "Wait for it"];
  it("is empty when the chosen text is an option", () => {
    expect(ownHookText(options, "Everything spins but him")).toBe("");
    expect(ownHookText(options, " Wait for it ")).toBe("");
    expect(ownHookText(options, "")).toBe("");
  });
  it("keeps what was typed", () => {
    expect(ownHookText(options, "My own words")).toBe("My own words");
  });
});

describe("deep link params", () => {
  it("reads and sets the open cut, keeping brand", () => {
    expect(cutFromParams("brand=wsc&cut=abc")).toBe("abc");
    expect(cutFromParams("brand=wsc")).toBeNull();
    expect(withCut("brand=wsc", "abc")).toBe("brand=wsc&cut=abc");
    expect(withCut("brand=wsc&cut=abc", "def")).toBe("brand=wsc&cut=def");
    expect(withCut("brand=wsc&cut=abc", null)).toBe("brand=wsc");
    expect(withCut("", null)).toBe("");
  });
  it("switches brand and drops the cut", () => {
    expect(withBrand("brand=a&cut=x", "b")).toBe("brand=b");
    expect(withBrand("", "b")).toBe("brand=b");
  });
});

describe("keeping opening text in the frame", () => {
  it("measures the widest line", () => {
    expect(widestLinePct(["i"], 7)).toBeLessThan(widestLinePct(["Everything spins"], 7));
  });
  it("moves the centre in so both edges stay inside", () => {
    expect(keepInFrame(10, 40)).toBe(20);
    expect(keepInFrame(90, 40)).toBe(80);
    expect(keepInFrame(50, 40)).toBe(50);
    expect(keepInFrame(50, 120)).toBe(50);
  });
});

describe("asksForVoiceOver / soundLabel", () => {
  it("asks only when a script was written and nothing is recorded yet", () => {
    expect(asksForVoiceOver({ mode: "voice", recorded: false, script: "Read this" })).toBe(true);
    expect(asksForVoiceOver({ mode: "voice", recorded: false })).toBe(false);
    expect(asksForVoiceOver({ mode: "voice", recorded: false, script: "  " })).toBe(false);
    expect(asksForVoiceOver({ mode: "voice", recorded: true, script: "Read this" })).toBe(false);
    expect(asksForVoiceOver({ mode: "music", recorded: false, script: "Read this" })).toBe(false);
  });
  it("calls a talking cut talking, not a voice-over", () => {
    expect(soundLabel({ mode: "voice", recorded: false })).toBe("talking");
    expect(soundLabel({ mode: "voice", recorded: true })).toBe("voice-over");
    expect(soundLabel({ mode: "voice", recorded: false, script: "x" })).toBe("voice-over");
    expect(soundLabel({ mode: "music", recorded: false })).toBe("no voice-over");
  });
});
