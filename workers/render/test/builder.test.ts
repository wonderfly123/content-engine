/** The render service's builder-mode and newer job fields: owner without a callback, the bed's start, gain and fade, bedOutput, per-clip LUTs, the report, and transcribe jobs. */
import { describe, expect, it } from "vitest";
import { validateJob, type RenderJob, type TranscribeJob } from "../src/contract.ts";

const URL1 = "https://acct.r2.cloudflarestorage.com/b/ws/library/a.mov?X-Amz-Signature=abc";
const render = (over: Record<string, unknown> = {}) => ({
  kind: "render", jobId: "11111111-1111-4111-8111-111111111111",
  clips: [{ url: URL1, in: 1, dur: 3, speed: 1, cropX: 0.5, sound: false }],
  audio: { url: "https://acct.r2.cloudflarestorage.com/b/ws/cuts/c.mp4?X-Amz-Signature=def" },
  output: { url: "https://acct.r2.cloudflarestorage.com/b/ws/cuts/out.mp4?X-Amz-Signature=ghi", contentType: "video/mp4" },
  callbackUrl: "https://app.nekter.io/api/reels/render-callback", ...over,
});
const proxy = (over: Record<string, unknown> = {}) => ({
  kind: "proxy", jobId: "22222222-2222-4222-8222-222222222222", source: { url: URL1 },
  output: { url: "https://acct.r2.cloudflarestorage.com/b/ws/proxy/a.mp4?X-Amz-Signature=jkl", contentType: "video/mp4" },
  callbackUrl: "https://app.nekter.io/api/reels/render-callback", ...over,
});
const error = (raw: unknown) => {
  const v = validateJob(raw);
  return v.ok ? null : v.error;
};

describe("validateJob: builder mode (owner, no callback)", () => {
  const noCallback = (over: Record<string, unknown> = {}) => render({ owner: "brand_01-A", callbackUrl: undefined, ...over });

  it("takes an owner of 1 to 80 letters, digits, dashes and underscores, and keeps it after the callback", () => {
    const v = validateJob(render({ owner: "brand_01-A" }));
    expect(v.ok && Object.keys(v.job)).toEqual(["kind", "jobId", "clips", "audio", "text", "voice", "captions", "output", "callbackUrl", "owner"]);
    expect(error(render({ owner: "a".repeat(80) }))).toBeNull();
    for (const owner of ["", "a".repeat(81), "has space", "../x", 5]) expect(error(render({ owner }))).toMatch(/owner/);
    expect(validateJob(render({ owner: null })).ok).toBe(true);
  });

  it("lets the callback go only when an owner is set", () => {
    const v = validateJob(noCallback());
    expect(v.ok && "callbackUrl" in v.job).toBe(false);
    expect(v.ok && v.job.owner).toBe("brand_01-A");
    expect(validateJob(noCallback({ callbackUrl: null })).ok).toBe(true);
    expect(error(render({ callbackUrl: undefined }))).toBe('"callbackUrl" must be an https link.');
    expect(error(render({ callbackUrl: null }))).toMatch(/callbackUrl/);
  });

  it("still refuses a callback that is given but is not an https link", () => {
    expect(error(noCallback({ callbackUrl: "http://app.nekter.io/cb" }))).toMatch(/callbackUrl/);
    expect(error(noCallback({ callbackUrl: 5 }))).toMatch(/callbackUrl/);
  });

  it("works for proxy jobs too", () => {
    const v = validateJob(proxy({ owner: "b1", callbackUrl: undefined }));
    expect(v.ok && v.job.kind === "proxy" && v.job.owner).toBe("b1");
    expect(error(proxy({ callbackUrl: undefined }))).toMatch(/callbackUrl/);
  });
});

describe("validateJob: the bed's start, gain and fade", () => {
  const bed = (over: Record<string, unknown>) => ({ url: "https://acct.r2.cloudflarestorage.com/b/m.m4a?sig=1", ...over });
  const audio = (over: Record<string, unknown>) => {
    const v = validateJob(render({ audio: bed(over) }));
    return v.ok ? (v.job as RenderJob).audio : null;
  };

  it("keeps only the fields that were given, so an old job's bed is just its link", () => {
    expect(audio({})).toEqual({ url: bed({}).url });
    expect(audio({ in: 12.5, gainDb: -6, fadeOut: 2 })).toEqual({ url: bed({}).url, in: 12.5, gainDb: -6, fadeOut: 2 });
    expect(audio({ in: 0, gainDb: 0, fadeOut: 0 })).toEqual({ url: bed({}).url, in: 0, gainDb: 0, fadeOut: 0 });
    expect(audio({ junk: 1 })).toEqual({ url: bed({}).url });
  });

  it("holds in to 0 to 3600, gainDb to -30 to 6 and fadeOut to 0 to 5, with a plain sentence", () => {
    expect(audio({ in: 3600, gainDb: 6, fadeOut: 5 })).not.toBeNull();
    expect(audio({ gainDb: -30 })).not.toBeNull();
    expect(error(render({ audio: bed({ in: -1 }) }))).toBe('"audio.in" must be seconds from 0 to 3600.');
    expect(error(render({ audio: bed({ in: 3601 }) }))).toMatch(/audio\.in/);
    expect(error(render({ audio: bed({ in: "5" }) }))).toMatch(/audio\.in/);
    expect(error(render({ audio: bed({ gainDb: 6.5 }) }))).toBe('"audio.gainDb" must be from -30 to 6.');
    expect(error(render({ audio: bed({ gainDb: -31 }) }))).toMatch(/gainDb/);
    expect(error(render({ audio: bed({ gainDb: null }) }))).toMatch(/gainDb/);
    expect(error(render({ audio: bed({ fadeOut: 5.1 }) }))).toBe('"audio.fadeOut" must be seconds from 0 to 5.');
    expect(error(render({ audio: bed({ fadeOut: -0.1 }) }))).toMatch(/fadeOut/);
    expect(error(render({ audio: bed({ fadeOut: Number.NaN }) }))).toMatch(/fadeOut/);
  });
});

describe("validateJob: bedOutput, per-clip lut and report", () => {
  const BED = "https://acct.r2.cloudflarestorage.com/b/ws/builder/j/bed.m4a?X-Amz-Signature=bed";
  const LUT = "https://acct.r2.cloudflarestorage.com/b/shared/luts/nlog.cube?X-Amz-Signature=lut";
  const SHEET = "https://acct.r2.cloudflarestorage.com/b/ws/builder/j/sheet-01.jpg?X-Amz-Signature=s1";
  const ok = (over: Record<string, unknown>) => {
    const v = validateJob(render(over));
    return v.ok ? (v.job as RenderJob) : null;
  };

  it("takes bedOutput only as an https link with audio/mp4, and leaves the key out when absent", () => {
    expect(ok({ bedOutput: { url: BED, contentType: "audio/mp4" } })?.bedOutput).toEqual({ url: BED, contentType: "audio/mp4" });
    expect(ok({})).not.toHaveProperty("bedOutput");
    expect(ok({ bedOutput: null })).not.toHaveProperty("bedOutput");
    for (const bedOutput of [{ url: BED, contentType: "video/mp4" }, { url: "http://x.example.com/b", contentType: "audio/mp4" }, { url: BED }, "x"]) {
      expect(error(render({ bedOutput }))).toBe('"bedOutput" needs an https "url" and "contentType" audio/mp4.');
    }
  });

  it("takes a lut per clip as an https link, and keeps clips without one exactly as they were", () => {
    const clip = { url: URL1, in: 0, dur: 2, speed: 1, cropX: null, sound: false };
    expect(ok({ clips: [{ ...clip, lut: { url: LUT, extra: 1 } }, clip] })?.clips).toEqual([{ ...clip, lut: { url: LUT } }, clip]);
    expect(ok({ clips: [{ ...clip, lut: null }] })?.clips[0]).not.toHaveProperty("lut");
    for (const lut of [{ url: "http://x.example.com/a.cube" }, { url: "https://127.0.0.1/a.cube" }, {}, "x", 5]) {
      expect(error(render({ clips: [clip, { ...clip, lut }] }))).toBe('Clip 2 needs "lut.url" as an https link, or "lut" null.');
    }
  });

  it("takes a report of 1 to 20 sheets, each an https link, 1 to 30 times inside the cut and 1 to 10 columns", () => {
    const sheet = (over: Record<string, unknown> = {}) => ({ url: SHEET, times: [0, 1.5, 2.9], columns: 3, ...over });
    expect(ok({ report: { sheets: [sheet()] } })?.report).toEqual({ sheets: [sheet()] });
    expect(ok({ report: { sheets: [sheet({ times: [3] })], extra: 1 } })?.report).toEqual({ sheets: [sheet({ times: [3] })] });
    expect(ok({})).not.toHaveProperty("report");
    expect(error(render({ report: { sheets: Array(20).fill(sheet()) } }))).toBeNull();
    expect(error(render({ report: { sheets: Array(21).fill(sheet()) } }))).toBe('"report.sheets" must hold 1 to 20 sheets.');
    expect(error(render({ report: { sheets: [] } }))).toMatch(/1 to 20/);
    expect(error(render({ report: 5 }))).toMatch(/report/);
    expect(error(render({ report: { sheets: [sheet({ url: "http://x.example.com/s.jpg" })] } }))).toBe('Report sheet 1 needs an https "url".');
    expect(error(render({ report: { sheets: [sheet(), sheet({ times: [] })] } }))).toMatch(/Report sheet 2 needs "times" as 1 to 30 seconds from 0 to 3\./);
    expect(error(render({ report: { sheets: [sheet({ times: Array(31).fill(1) })] } }))).toMatch(/times/);
    expect(error(render({ report: { sheets: [sheet({ times: [-1] })] } }))).toMatch(/times/);
    expect(error(render({ report: { sheets: [sheet({ times: [3.5] })] } }))).toMatch(/from 0 to 3\./); // the cut is 3 seconds
    expect(error(render({ report: { sheets: [sheet({ times: [1, "2"] })] } }))).toMatch(/times/);
    for (const columns of [0, 11, 2.5, "3", undefined]) expect(error(render({ report: { sheets: [sheet({ columns })] } }))).toBe('Report sheet 1 needs "columns" as a whole number from 1 to 10.');
    expect(error(render({ report: { sheets: [sheet({ columns: 10 })] } }))).toBeNull();
    expect(error(render({ report: { sheets: [sheet({ columns: 1 })] } }))).toBeNull();
  });
});

describe("validateJob: transcribe", () => {
  const transcribe = (over: Record<string, unknown> = {}) => ({ kind: "transcribe", jobId: "33333333-3333-4333-8333-333333333333", owner: "b1", source: { url: URL1 }, ...over });
  const job = (over: Record<string, unknown> = {}) => {
    const v = validateJob(transcribe(over));
    return v.ok ? (v.job as TranscribeJob) : null;
  };

  it("needs no output and no callback (with an owner), and fills in the language and start", () => {
    expect(job()).toEqual({ kind: "transcribe", jobId: "33333333-3333-4333-8333-333333333333", source: { url: URL1, in: 0 }, language: "en", owner: "b1" });
    expect(job({ source: { url: URL1, in: 12.5, dur: 30, junk: 1 }, language: "es", callbackUrl: "https://app.nekter.io/cb" })).toEqual({
      kind: "transcribe", jobId: "33333333-3333-4333-8333-333333333333", source: { url: URL1, in: 12.5, dur: 30 }, language: "es", callbackUrl: "https://app.nekter.io/cb", owner: "b1",
    });
  });

  it("holds dur to 0.3 to 900, in to 0 or more, and the language to 2 lower-case letters", () => {
    expect(job({ source: { url: URL1, dur: 0.3 } })).not.toBeNull();
    expect(job({ source: { url: URL1, dur: 900 } })).not.toBeNull();
    expect(error(transcribe({ source: { url: URL1, dur: 0.29 } }))).toBe('"source.dur" must be from 0.3 to 900 seconds.');
    expect(error(transcribe({ source: { url: URL1, dur: 901 } }))).toMatch(/source\.dur/);
    expect(error(transcribe({ source: { url: URL1, dur: "9" } }))).toMatch(/source\.dur/);
    expect(error(transcribe({ source: { url: URL1, in: -1 } }))).toMatch(/source\.in/);
    expect(error(transcribe({ source: { url: URL1, in: 86401 } }))).toMatch(/source\.in/);
    for (const language of ["EN", "eng", "e", 5, null, ""]) expect(error(transcribe({ language }))).toBe('"language" must be a 2-letter code like "en".');
  });

  it("checks the source link, the callback rule and the job id like every other job", () => {
    expect(error(transcribe({ source: { url: "http://x.example.com/a" } }))).toBe('"source.url" must be an https link.');
    expect(error(transcribe({ source: null }))).toMatch(/source\.url/);
    expect(error(transcribe({ owner: undefined }))).toBe('"callbackUrl" must be an https link.');
    expect(error(transcribe({ jobId: "x" }))).toMatch(/jobId/);
    expect(error(render({ kind: "other" }))).toBe('"kind" must be "render", "proxy", "transcribe", "pictures" or "prepare".');
  });
});

describe("formerRunners", () => {
  it("lists every other runner a job could be on under pool sizes 1 to 32, without its home", async () => {
    const { formerRunners, runnerName } = await import("../src/runtime.ts");
    const id = "079a08e4-f03e-407f-a1d8-cb75f0c2996d";
    const home = runnerName(id, 6);
    const others = formerRunners(id, home);
    expect(others).not.toContain(home);
    expect(new Set(others).size).toBe(others.length);
    expect(others).toContain(runnerName(id, 2) === home ? runnerName(id, 3) : runnerName(id, 2));
    for (let size = 1; size <= 32; size++) expect([home, ...others]).toContain(runnerName(id, size));
  });
});
