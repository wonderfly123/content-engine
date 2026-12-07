/** The quality report, the transcribe job's pure half, and the result the runner concludes with. */
import { describe, expect, it } from "vitest";
import { NET_ARGS } from "../src/plan.ts";
import { clampTime, cleanReport, detectArgs, parseDetect, sheetArgs } from "../src/report.ts";
import { cleanResult } from "../src/result.ts";
import { audioSeconds, durationArgs, extractArgs, mapWhisper, parseDuration, parseVolume, TRANSCRIBE_MAX_SECONDS, volumeArgs } from "../src/transcribe.ts";

describe("report: ffmpeg arguments", () => {
  it("runs blackdetect, freezedetect and ebur128 with true peak in one pass over the file", () => {
    const a = detectArgs("/w/out.mp4");
    const vf = a[a.indexOf("-vf") + 1];
    expect(vf).toBe("blackdetect=d=0.1:pix_th=0.10,freezedetect=n=-60dB:d=0.5");
    expect(a[a.indexOf("-af") + 1]).toBe("ebur128=peak=true:framelog=verbose");
    expect(a).toEqual(expect.arrayContaining(["-v", "info", "-i", "/w/out.mp4", "-f", "null"]));
  });

  it("makes a sheet from one seeked input per time, 216x384 each, tiled `columns` wide, as one JPEG", () => {
    const a = sheetArgs("/w/out.mp4", { times: [0.5, 3, 7.25, 9], columns: 3 }, 10, "/w/sheet-01.jpg");
    expect(a.filter((x) => x === "-ss")).toEqual(["-ss", "-ss", "-ss", "-ss"]);
    expect(a.filter((x) => x === "/w/out.mp4")).toHaveLength(4);
    expect(a[a.indexOf("-ss") + 1]).toBe("0.500");
    const g = a[a.indexOf("-filter_complex") + 1];
    expect(g).toContain("[2:v]trim=end_frame=1,setpts=PTS-STARTPTS,scale=216:384");
    expect(g).toContain("[f0][f1][f2][f3]concat=n=4:v=1:a=0,tile=3x2:padding=0:margin=0[sheet]");
    expect(a).toEqual(expect.arrayContaining(["-map", "[sheet]", "-frames:v", "1", "-q:v", "4", "/w/sheet-01.jpg"]));
  });

  it("keeps the order of the times, tiles one row for columns above the count, and one column when asked", () => {
    const a = sheetArgs("f.mp4", { times: [10, 1], columns: 10 }, 10, "o.jpg");
    expect(a.filter((x) => /^\d+\.\d{3}$/.test(x))).toEqual(["9.967", "1.000"]);
    expect(a[a.indexOf("-filter_complex") + 1]).toContain("tile=2x1");
    expect(sheetArgs("f.mp4", { times: [1, 2, 3], columns: 1 }, 10, "o.jpg")[sheetArgs("f.mp4", { times: [1, 2, 3], columns: 1 }, 10, "o.jpg").indexOf("-filter_complex") + 1]).toContain("tile=1x3");
  });

  it("never seeks past the last frame of the cut", () => {
    expect(clampTime(12, 10)).toBeCloseTo(10 - 1 / 30, 6);
    expect(clampTime(-1, 10)).toBe(0);
    expect(clampTime(5, 10)).toBe(5);
    expect(clampTime(1, 0)).toBe(0);
  });
});

describe("report: reading ffmpeg's log", () => {
  const log = [
    "[blackdetect @ 0x1] black_start:0 black_end:0.233 black_duration:0.233",
    "[blackdetect @ 0x1] black_start:4.1 black_end:4.5 black_duration:0.4",
    "[freezedetect @ 0x2] lavfi.freezedetect.freeze_start: 2.5",
    "[freezedetect @ 0x2] lavfi.freezedetect.freeze_duration: 1.2",
    "[freezedetect @ 0x2] lavfi.freezedetect.freeze_end: 3.7",
    "[freezedetect @ 0x2] lavfi.freezedetect.freeze_start: 8.8",
    "[Parsed_ebur128_0 @ 0x3] Summary:",
    "",
    "  Integrated loudness:",
    "    I:         -14.23 LUFS",
    "    Threshold: -24.5 LUFS",
    "",
    "  True peak:",
    "    Peak:       -1.06 dBFS",
  ].join("\n");

  it("lists the black and frozen stretches, a freeze still open at the end running to the cut's end, and the loudness figures", () => {
    expect(parseDetect(log, 10)).toEqual({
      black: [{ from: 0, to: 0.233 }, { from: 4.1, to: 4.5 }],
      freeze: [{ from: 2.5, to: 3.7 }, { from: 8.8, to: 10 }],
      lufs: -14.2,
      truePeak: -1.1,
    });
  });

  it("reports nothing found as empty lists, and unmeasurable loudness (-inf, or no summary) as null", () => {
    expect(parseDetect("nothing here", 5)).toEqual({ black: [], freeze: [], lufs: null, truePeak: null });
    expect(parseDetect("    I:         -inf LUFS\n    Peak:       -inf dBFS", 5)).toMatchObject({ lufs: null, truePeak: null });
  });

  it("takes the last summary when there are several", () => {
    expect(parseDetect("    I:   -30.0 LUFS\n    I:   -12.0 LUFS", 5).lufs).toBe(-12);
  });

  it("cleans a report down to its known fields", () => {
    expect(cleanReport({ black: [{ from: 1, to: 2, x: 1 }, { from: "a" }], freeze: "no", lufs: -14, truePeak: "x", sheets: 3, extra: 1 })).toEqual({
      black: [{ from: 1, to: 2 }], freeze: [], lufs: -14, truePeak: null, sheets: 3,
    });
    expect(cleanReport(null)).toBeNull();
    expect(cleanReport([])).toBeNull();
  });
});

describe("transcribe: the container's half", () => {
  const source = { url: "https://r2.example.com/a.mov?sig=1", in: 12.5 };

  it("cuts a mono 16 kHz 32k mp3 of the range, seeking before -i, and reading to the end (capped at 900 s) with no dur", () => {
    const a = extractArgs(source, "/w/audio.mp3");
    expect(a.indexOf("-ss")).toBeLessThan(a.indexOf("-i"));
    expect(a[a.indexOf("-ss") + 1]).toBe("12.500");
    expect(a[a.indexOf("-t") + 1]).toBe("900.000");
    expect(a).toEqual(expect.arrayContaining([...NET_ARGS, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k"]));
    expect(a[a.length - 1]).toBe("/w/audio.mp3");
    expect(extractArgs({ ...source, dur: 30 }, "o")[extractArgs({ ...source, dur: 30 }, "o").indexOf("-t") + 1]).toBe("30.000");
  });

  it("never reads more than 900 seconds", () => {
    expect(audioSeconds({})).toBe(TRANSCRIBE_MAX_SECONDS);
    expect(audioSeconds({ dur: 5000 })).toBe(900);
    expect(audioSeconds({ dur: 2.5 })).toBe(2.5);
  });

  it("measures volume with volumedetect and reads mean and max dB from the log", () => {
    expect(volumeArgs("/w/a.mp3")).toEqual(expect.arrayContaining(["-af", "volumedetect", "-f", "null"]));
    expect(parseVolume("[Parsed_volumedetect_0 @ 0x1] mean_volume: -23.14 dB\n[Parsed_volumedetect_0 @ 0x1] max_volume: -4.9 dB")).toEqual({ meanDb: -23.1, maxDb: -4.9 });
    expect(parseVolume("mean_volume: -inf dB\nmax_volume: -inf dB")).toEqual({ meanDb: null, maxDb: null });
    expect(parseVolume("")).toEqual({ meanDb: null, maxDb: null });
  });

  it("reads the length of the mp3 from ffprobe's JSON", () => {
    expect(durationArgs("/w/a.mp3")).toContain("format=duration");
    expect(parseDuration('{"format":{"duration":"4.2113"}}')).toBe(4.211);
    expect(parseDuration("{}")).toBe(0);
    expect(parseDuration("not json")).toBe(0);
  });
});

describe("transcribe: whisper's answer", () => {
  const answer = {
    text: " Hello there. Keep going. ",
    transcription_info: { language: "en", duration: 4.1 },
    segments: [
      { start: 0.5, end: 2.04, text: " Hello there.", temperature: 0, words: [{ word: " Hello", start: 0.5, end: 1.1 }, { word: " there.", start: 1.1, end: 2.04 }] },
      { start: 2.4, end: 3.9, text: " Keep going.", words: [{ word: " Keep", start: 2.4, end: 3 }, { word: " going.", start: 3, end: 3.9 }] },
    ],
  };

  it("maps segments and words to { from, to, text, words: [{ word, from, to }] } with the spaces trimmed", () => {
    expect(mapWhisper(answer)).toEqual({
      text: "Hello there. Keep going.",
      segments: [
        { from: 0.5, to: 2.04, text: "Hello there.", words: [{ word: "Hello", from: 0.5, to: 1.1 }, { word: "there.", from: 1.1, to: 2.04 }] },
        { from: 2.4, to: 3.9, text: "Keep going.", words: [{ word: "Keep", from: 2.4, to: 3 }, { word: "going.", from: 3, to: 3.9 }] },
      ],
    });
  });

  it("copes with segments that have no words, no times or no text, and with an answer that is not an object", () => {
    expect(mapWhisper({ segments: [{ start: 1, end: 2, text: "Hi" }, { start: 2, text: "no end" }, { start: 3, end: 4, text: "  " }, null, { start: 5, end: 6, text: "Yo", words: [{ word: "Yo" }, "x"] }] })).toEqual({
      text: "Hi Yo", segments: [{ from: 1, to: 2, text: "Hi", words: [] }, { from: 5, to: 6, text: "Yo", words: [] }],
    });
    for (const nothing of [null, undefined, "x", 5, [], {}]) expect(mapWhisper(nothing)).toEqual({ text: "", segments: [] });
  });
});

describe("the result the runner concludes with", () => {
  it("keeps a transcript result to its known fields and never the audio", () => {
    const r = cleanResult({
      ok: true, seconds: 4.2, hasAudio: true, meanDb: -20, maxDb: -2, computeSeconds: 6, audioBase64: "AAAA", text: "Hi", extra: 1,
      segments: [{ from: 0, to: 1, text: "Hi", words: [{ word: "Hi", from: 0, to: 1, junk: 1 }, { word: 5 }] }, { from: "x" }],
    } as never);
    expect(r).toEqual({ ok: true, seconds: 4.2, hasAudio: true, meanDb: -20, maxDb: -2, computeSeconds: 6, text: "Hi", segments: [{ from: 0, to: 1, text: "Hi", words: [{ word: "Hi", from: 0, to: 1 }] }] });
    expect(JSON.stringify(r)).not.toContain("AAAA");
  });

  it("keeps a render result as it always was, and adds bedSizeBytes, luts and report only when present", () => {
    const base = { ok: true as const, seconds: 5, sizeBytes: 9, width: 1080, height: 1920, computeSeconds: 2 };
    const old = cleanResult(base);
    expect(old).toEqual({ ...base, text: false, voice: false, captions: false, textSizePct: null, textColor: null, textWidthPct: null, captionsWidthPct: null });
    expect(old).not.toHaveProperty("report");
    expect(old).not.toHaveProperty("luts");
    expect(old).not.toHaveProperty("bedSizeBytes");
    const report = { black: [], freeze: [{ from: 1, to: 2 }], lufs: -14, truePeak: -1, sheets: 1 };
    expect(cleanResult({ ...base, bedSizeBytes: 100, luts: true, report })).toMatchObject({ bedSizeBytes: 100, luts: true, report });
    expect(cleanResult({ ...base, luts: false })).not.toHaveProperty("luts");
  });

  it("makes a failure one link-free sentence", () => {
    expect(cleanResult({ ok: false, error: "Upload failed for https://x.r2.cloudflarestorage.com/a?sig=1 now" })).toEqual({ ok: false, error: "Upload failed for [link] now" });
  });
});
