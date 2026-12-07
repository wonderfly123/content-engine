/**
 * The render service's contract: strict job validation, the bearer check, and the callback body and signature, checked
 * against the app's own verifier (lib/media/worker-signature.ts). Drop that one import when copying the service to another app.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { isValidWorkerSignature, signWorkerBody } from "@/lib/media/worker-signature";
import { deliverCallback } from "../src/callback.ts";
import {
  bearerMatches, callbackBody, instanceType, poolSize, retryDelayMs, runnerName, safeMessage, signBody, SIGNATURE_HEADER, validateJob, validUrl, withTimeout, type ProxyJob, type RenderJob,
} from "../src/contract.ts";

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

describe("validateJob: render", () => {
  it("accepts the contract's job and keeps only its fields", () => {
    const v = validateJob(render({ extra: 1, clips: [{ url: URL1, in: 0, dur: 2, speed: 2000, cropX: null, sound: true, junk: 1 }] }));
    expect(v.ok && (v.job as RenderJob).clips[0]).toEqual({ url: URL1, in: 0, dur: 2, speed: 2000, cropX: null, sound: true });
    expect(v.ok && Object.keys(v.job)).toEqual(["kind", "jobId", "clips", "audio", "text", "voice", "captions", "output", "callbackUrl"]);
  });

  it("takes audio null or missing, and cropX or sound missing as null / false", () => {
    for (const audio of [null, undefined]) {
      const v = validateJob(render({ audio, clips: [{ url: URL1, in: 0, dur: 1, speed: 1 }] }));
      expect(v.ok && (v.job as RenderJob).audio).toBeNull();
      expect(v.ok && (v.job as RenderJob).clips[0]).toMatchObject({ cropX: null, sound: false });
    }
  });

  it("holds 1 to 200 clips", () => {
    const c = { url: URL1, in: 0, dur: 0.5, speed: 1, cropX: null, sound: false };
    expect(error(render({ clips: [] }))).toMatch(/1 to 200/);
    expect(error(render({ clips: "x" }))).toMatch(/1 to 200/);
    expect(error(render({ clips: Array(201).fill(c) }))).toMatch(/1 to 200/);
    expect(error(render({ clips: Array(200).fill(c) }))).toBeNull();
  });

  it("checks every clip field's type and range, naming the clip", () => {
    const bad = (over: Record<string, unknown>) => error(render({ clips: [{ url: URL1, in: 0, dur: 1, speed: 1, cropX: null, sound: false }, { url: URL1, in: 0, dur: 1, speed: 1, cropX: null, sound: false, ...over }] }));
    expect(bad({ in: -1 })).toMatch(/^Clip 2 .*"in"/);
    expect(bad({ in: "1" })).toMatch(/"in"/);
    expect(bad({ dur: 0 })).toMatch(/"dur"/);
    expect(bad({ dur: Infinity })).toMatch(/"dur"/);
    expect(bad({ speed: 0 })).toMatch(/"speed"/);
    expect(bad({ speed: -1 })).toMatch(/"speed"/);
    expect(bad({ speed: 2001 })).toMatch(/"speed"/);
    expect(bad({ speed: 2000 })).toBeNull();
    expect(bad({ cropX: 1.01 })).toMatch(/"cropX"/);
    expect(bad({ cropX: -0.1 })).toMatch(/"cropX"/);
    expect(bad({ cropX: "0.5" })).toMatch(/"cropX"/);
    expect(bad({ cropX: 0 })).toBeNull();
    expect(bad({ cropX: 1 })).toBeNull();
    expect(bad({ sound: "yes" })).toMatch(/"sound"/);
    expect(bad({ url: "http://acct.r2.cloudflarestorage.com/a.mov" })).toMatch(/https/);
    expect(error(render({ clips: [null] }))).toMatch(/^Clip 1/);
  });

  it("refuses a cut longer than 180 seconds, counted in output frames", () => {
    const c = (dur: number, speed = 1) => ({ url: URL1, in: 0, dur, speed, cropX: null, sound: false });
    expect(error(render({ clips: [c(180)] }))).toBeNull();
    expect(error(render({ clips: [c(180.04)] }))).toMatch(/180 seconds/);
    expect(error(render({ clips: [c(100), c(80)] }))).toBeNull();
    expect(error(render({ clips: [c(100), c(80.1)] }))).toMatch(/180 seconds/);
    expect(error(render({ clips: [c(3600, 20)] }))).toBeNull(); // 180 s once sped up
    expect(error(render({ clips: [c(7200, 2)] }))).toMatch(/180 seconds/);
  });

  it("checks the bed, output, callback and job id", () => {
    expect(error(render({ audio: { url: "ftp://x.example.com/a" } }))).toMatch(/audio/);
    expect(error(render({ audio: "x" }))).toMatch(/audio/);
    expect(error(render({ output: { url: URL1, contentType: "video/quicktime" } }))).toMatch(/video\/mp4/);
    expect(error(render({ output: { url: "http://x.example.com/o", contentType: "video/mp4" } }))).toMatch(/output/);
    expect(error(render({ output: null }))).toMatch(/output/);
    expect(error(render({ callbackUrl: "http://app.nekter.io/cb" }))).toMatch(/callbackUrl/);
    expect(error(render({ callbackUrl: undefined }))).toMatch(/callbackUrl/);
    expect(error(render({ jobId: "short" }))).toMatch(/jobId/);
    expect(error(render({ jobId: "../../etc/passwd-and-more" }))).toMatch(/jobId/);
    expect(error(render({ jobId: 12345678 }))).toMatch(/jobId/);
    expect(error(render({ kind: "other" }))).toMatch(/kind/);
    expect(error([])).toMatch(/object/);
    expect(error(null)).toMatch(/object/);
  });
});

describe("validateJob: opening text and voice-over", () => {
  const VOICE = "https://acct.r2.cloudflarestorage.com/b/ws/voice/v.webm?X-Amz-Signature=mno";
  const text = (over: Record<string, unknown> = {}) => ({ value: "Hello", seconds: 3, x: 50, y: 40, ...over });
  const job = (over: Record<string, unknown>) => {
    const v = validateJob(render(over));
    return v.ok ? (v.job as RenderJob) : null;
  };

  it("takes text and voice absent or null as none", () => {
    for (const none of [undefined, null]) {
      expect(job({ text: none, voice: none })).toMatchObject({ text: null, voice: null });
    }
    expect(job({})).toMatchObject({ text: null, voice: null });
  });

  it("keeps only the known text fields, with the value trimmed and line breaks kept", () => {
    // A job from an app that does not send size or colour gets today's look: 7% of the width, the house yellow.
    expect(job({ text: text({ value: "  Day one\nof the build  ", extra: 1 }) })?.text).toEqual({ value: "Day one\nof the build", seconds: 3, x: 50, y: 40, sizePct: 7, widthPct: 88, color: "#E3A838" });
    expect(job({ voice: { url: VOICE, extra: 1 } })?.voice).toEqual({ url: VOICE });
  });

  it("holds the value to 1 to 120 characters after trimming", () => {
    expect(error(render({ text: text({ value: "" }) }))).toMatch(/"text.value".*1 to 120/);
    expect(error(render({ text: text({ value: "  \n " }) }))).toMatch(/1 to 120/);
    expect(error(render({ text: text({ value: 5 }) }))).toMatch(/1 to 120/);
    expect(error(render({ text: text({ value: "x".repeat(121) }) }))).toMatch(/1 to 120/);
    expect(error(render({ text: text({ value: "x".repeat(120) }) }))).toBeNull();
    expect(error(render({ text: text({ value: `  ${"x".repeat(120)}  ` }) }))).toBeNull();
    expect(error(render({ text: text({ value: "\u{1F600}".repeat(120) }) }))).toBeNull(); // counted in characters, not UTF-16 units
  });

  it("refuses control characters other than the line break", () => {
    for (const bad of ["a\tb", "a\rb", "a\u0000b", "a\u001bb", "a\u007fb", "a\u0085b"]) expect(error(render({ text: text({ value: bad }) }))).toMatch(/control/);
    expect(error(render({ text: text({ value: "a\nb\n\nc" }) }))).toBeNull();
  });

  it("holds seconds to 0.5 to 10, x to 10 to 90 and y to 5 to 95", () => {
    const bad = (over: Record<string, unknown>) => error(render({ text: text(over) }));
    expect(bad({ seconds: 0.49 })).toMatch(/"text.seconds"/);
    expect(bad({ seconds: 10.01 })).toMatch(/"text.seconds"/);
    expect(bad({ seconds: "3" })).toMatch(/"text.seconds"/);
    expect(bad({ seconds: Infinity })).toMatch(/"text.seconds"/);
    expect(bad({ seconds: 0.5 })).toBeNull();
    expect(bad({ seconds: 10 })).toBeNull();
    expect(bad({ x: 9.9 })).toMatch(/"text.x"/);
    expect(bad({ x: 90.1 })).toMatch(/"text.x"/);
    expect(bad({ x: undefined })).toMatch(/"text.x"/);
    expect(bad({ x: 10 })).toBeNull();
    expect(bad({ x: 90 })).toBeNull();
    expect(bad({ y: 4.9 })).toMatch(/"text.y"/);
    expect(bad({ y: 95.1 })).toMatch(/"text.y"/);
    expect(bad({ y: NaN })).toMatch(/"text.y"/);
    expect(bad({ y: 5 })).toBeNull();
    expect(bad({ y: 95 })).toBeNull();
    expect(error(render({ text: "Hello" }))).toMatch(/"text" must be an object/);
    expect(error(render({ text: [] }))).toMatch(/"text" must be an object/);
  });

  it("checks the voice link like the other links", () => {
    expect(error(render({ voice: { url: VOICE } }))).toBeNull();
    expect(error(render({ voice: { url: "http://acct.r2.cloudflarestorage.com/v.webm" } }))).toMatch(/"voice.url"/);
    expect(error(render({ voice: { url: "https://user:pw@acct.r2.cloudflarestorage.com/v.webm" } }))).toMatch(/"voice.url"/);
    expect(error(render({ voice: { url: "https://localhost/v.webm" } }))).toMatch(/"voice.url"/);
    expect(error(render({ voice: { url: "https://10.0.0.1/v.webm" } }))).toMatch(/"voice.url"/);
    expect(error(render({ voice: { url: 5 } }))).toMatch(/"voice.url"/);
    expect(error(render({ voice: {} }))).toMatch(/"voice.url"/);
    expect(error(render({ voice: "x" }))).toMatch(/"voice.url"/);
  });

  it("takes the text's size (3 to 14) and #RRGGBB colour, upper-cased", () => {
    expect(job({ text: text({ sizePct: 12.5, color: "#ffffff" }) })?.text).toMatchObject({ sizePct: 12.5, color: "#FFFFFF" });
    expect(job({ text: text({ sizePct: 3 }) })?.text).toMatchObject({ sizePct: 3 });
    expect(job({ text: text({ sizePct: 14 }) })?.text).toMatchObject({ sizePct: 14 });
    for (const sizePct of [2.9, 14.1, "7", NaN, Infinity, null]) expect(error(render({ text: text({ sizePct }) })), String(sizePct)).toMatch(/"text.sizePct" must be from 3 to 14/);
    for (const color of ["white", "#FFF", "FFFFFF", "#GGGGGG", "#FFFFFF ", "#FFFFFF00", "0xFFFFFF", "url(#x)", 0xffffff, null, "#FFF'FF"]) {
      expect(error(render({ text: text({ color }) })), String(color)).toMatch(/"text.color" must be a colour/);
    }
  });

  it("takes the text's line width (30 to 95 percent of the frame), 88 when absent", () => {
    expect(job({ text: text() })?.text).toMatchObject({ widthPct: 88 });
    expect(job({ text: text({ widthPct: 30 }) })?.text).toMatchObject({ widthPct: 30 });
    expect(job({ text: text({ widthPct: 95 }) })?.text).toMatchObject({ widthPct: 95 });
    expect(job({ text: text({ widthPct: 52.5 }) })?.text).toMatchObject({ widthPct: 52.5 });
    for (const widthPct of [29.9, 95.1, 0, -50, 100, "60", NaN, Infinity, null, {}]) expect(error(render({ text: text({ widthPct }) })), String(widthPct)).toMatch(/"text.widthPct" must be from 30 to 95/);
  });

  it("leaves a proxy job alone", () => {
    const v = validateJob(proxy({ text: text(), voice: { url: VOICE } }));
    expect(v.ok && Object.keys(v.job)).toEqual(["kind", "jobId", "source", "output", "callbackUrl"]);
  });
});

describe("validateJob: captions", () => {
  const line = (over: Record<string, unknown> = {}) => ({ from: 1, to: 2.5, text: "We poured it in one day", ...over });
  const job = (captions: unknown) => {
    const v = validateJob(render({ captions }));
    return v.ok ? (v.job as RenderJob) : null;
  };

  it("takes captions absent or null as none, and keeps only the known fields", () => {
    expect(job(undefined)?.captions).toBeNull();
    expect(job(null)?.captions).toBeNull();
    expect(job({ lines: [line({ extra: 1, text: "  Hi  " })], y: 80, sizePct: 5, color: "#111111", junk: true })?.captions).toEqual({ lines: [{ from: 1, to: 2.5, text: "Hi" }], y: 80, sizePct: 5, widthPct: 88, color: "#111111" });
  });

  it("gives a style left out the defaults: y 70, 6% of the width, the house yellow", () => {
    expect(job({ lines: [line()] })?.captions).toMatchObject({ y: 70, sizePct: 6, widthPct: 88, color: "#E3A838" });
  });

  it("takes the captions' line width (30 to 95) and refuses anything else", () => {
    expect(job({ lines: [line()], widthPct: 40 })?.captions).toMatchObject({ widthPct: 40 });
    for (const widthPct of [29, 96, "40", NaN, null]) expect(error(render({ captions: { lines: [line()], widthPct } })), String(widthPct)).toMatch(/"captions.widthPct" must be from 30 to 95/);
  });

  it("does not need the lines in order, and allows lines that overlap", () => {
    expect(job({ lines: [line({ from: 5, to: 6 }), line({ from: 0, to: 1 }), line({ from: 0.5, to: 2 })] })?.captions?.lines.map((l) => l.from)).toEqual([5, 0, 0.5]);
  });

  it("refuses bad lines with a plain sentence that names the line", () => {
    const bad = (l: unknown) => error(render({ captions: { lines: [line(), l] } }));
    expect(bad(line({ to: 1 }))).toMatch(/Caption line 2 needs "to" after "from"/);
    expect(bad(line({ from: 2.5, to: 2.5 }))).toMatch(/Caption line 2 needs "to" after "from"/);
    expect(bad(line({ from: -1 }))).toMatch(/Caption line 2 needs "from"/);
    expect(bad(line({ to: 181 }))).toMatch(/at most 180/);
    expect(bad(line({ from: "1" }))).toMatch(/Caption line 2 needs "from"/);
    expect(bad(line({ text: "" }))).toMatch(/Caption line 2 needs "text" of 1 to 200/);
    expect(bad(line({ text: "   " }))).toMatch(/1 to 200/);
    expect(bad(line({ text: "x".repeat(201) }))).toMatch(/1 to 200/);
    expect(bad(line({ text: "\u{1F600}".repeat(200) }))).toBeNull(); // counted in characters
    for (const t of ["a\nb", "a\tb", "a\rb", "a\u0000b", "a\u007fb", "a\u0085b"]) expect(bad(line({ text: t })), JSON.stringify(t)).toMatch(/control characters or line breaks/);
    expect(bad("x")).toMatch(/Caption line 2 must be an object/);
  });

  it("holds the list to 1 to 400 lines and checks the style", () => {
    expect(error(render({ captions: { lines: [] } }))).toMatch(/1 to 400 lines/);
    expect(error(render({ captions: { lines: Array.from({ length: 401 }, () => line()) } }))).toMatch(/1 to 400 lines/);
    expect(error(render({ captions: { lines: Array.from({ length: 400 }, () => line()) } }))).toBeNull();
    expect(error(render({ captions: "Hi" }))).toMatch(/"captions" must be an object/);
    expect(error(render({ captions: { lines: [line()], y: 4 } }))).toMatch(/"captions.y"/);
    expect(error(render({ captions: { lines: [line()], y: 96 } }))).toMatch(/"captions.y"/);
    expect(error(render({ captions: { lines: [line()], sizePct: 15 } }))).toMatch(/"captions.sizePct"/);
    expect(error(render({ captions: { lines: [line()], color: "yellow" } }))).toMatch(/"captions.color"/);
  });

  it("leaves a proxy job alone", () => {
    const v = validateJob(proxy({ captions: { lines: [line()] } }));
    expect(v.ok && Object.keys(v.job)).toEqual(["kind", "jobId", "source", "output", "callbackUrl"]);
  });
});

describe("validateJob: proxy", () => {
  it("accepts the contract's job", () => {
    const v = validateJob(proxy());
    expect(v.ok && (v.job as ProxyJob).source.url).toBe(URL1);
  });
  it("needs an https source", () => {
    expect(error(proxy({ source: { url: "http://x.example.com/a" } }))).toMatch(/source\.url/);
    expect(error(proxy({ source: null }))).toMatch(/source\.url/);
    expect(error(proxy({ output: { url: URL1, contentType: "image/jpeg" } }))).toMatch(/video\/mp4/);
  });
});

describe("links", () => {
  it("must be https, with no credentials, no local names and no bare IP addresses", () => {
    for (const u of ["http://a.example.com/x", "https://user:pw@a.example.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://10.0.0.5:8080/x", "https://[::1]/x", "https://db.internal/x", "https://nas.local/x", "https://intranet/x", "file:///etc/passwd", "javascript:alert(1)", "", "x"]) {
      expect(validUrl(u), u).toBeNull();
    }
    expect(validUrl(URL1)).toBe(URL1);
    expect(validUrl(`https://a.example.com/${"x".repeat(5000)}`)).toBeNull();
  });
  it("allows http and local hosts only when asked (the local end-to-end check)", () => {
    expect(validUrl("http://127.0.0.1:8080/x", { allowInsecure: true })).toBe("http://127.0.0.1:8080/x");
    expect(validUrl("ftp://127.0.0.1/x", { allowInsecure: true })).toBeNull();
  });
});

describe("secrets and the callback", () => {
  it("compares the bearer token exactly", async () => {
    expect(await bearerMatches("Bearer s3cret", "s3cret")).toBe(true);
    expect(await bearerMatches("Bearer s3cret ", "s3cret")).toBe(false);
    expect(await bearerMatches("bearer s3cret", "s3cret")).toBe(false);
    expect(await bearerMatches("s3cret", "s3cret")).toBe(false);
    expect(await bearerMatches(null, "s3cret")).toBe(false);
    expect(await bearerMatches("Bearer ", "")).toBe(false);
  });

  it("builds the contract's callback bodies in a fixed key order", () => {
    const job = { jobId: "11111111-1111-4111-8111-111111111111", kind: "render" as const };
    expect(callbackBody(job, { ok: true, seconds: 5.2, sizeBytes: 1658944, width: 1080, height: 1920, computeSeconds: 6.2, text: true, voice: false, captions: true, textSizePct: 9.5, textColor: "#FFFFFF", textWidthPct: 60, captionsWidthPct: 88 })).toBe(
      '{"jobId":"11111111-1111-4111-8111-111111111111","kind":"render","ok":true,"seconds":5.2,"sizeBytes":1658944,"width":1080,"height":1920,"computeSeconds":6.2,' +
        '"text":true,"voice":false,"captions":true,"textSizePct":9.5,"textColor":"#FFFFFF","textWidthPct":60,"captionsWidthPct":88}',
    );
    // A result that does not say (an old container) reports nothing as applied, so the app can tell.
    expect(callbackBody(job, { ok: true, seconds: 5.2, sizeBytes: 1, width: 1080, height: 1920, computeSeconds: 6.2 })).toMatch(/"computeSeconds":6.2,"text":false,"voice":false,"captions":false,"textSizePct":null,"textColor":null,"textWidthPct":null,"captionsWidthPct":null}$/);
    expect(callbackBody(job, { ok: true, seconds: 5.2, sizeBytes: 1, width: 1080, height: 1920, computeSeconds: 6.2, text: true, voice: true })).toMatch(/"text":true,"voice":true,"captions":false/);
    // No text burned: no size or colour is reported, whatever the result held.
    expect(callbackBody(job, { ok: true, seconds: 5.2, sizeBytes: 1, width: 1080, height: 1920, computeSeconds: 6.2, text: false, textSizePct: 7, textColor: "#E3A838", textWidthPct: 50, captions: false, captionsWidthPct: 50 })).toMatch(/"textSizePct":null,"textColor":null,"textWidthPct":null,"captionsWidthPct":null}$/);
    expect(callbackBody({ ...job, kind: "proxy" }, { ok: true, seconds: 4, sizeBytes: 9, width: 960, height: 540, computeSeconds: 2, text: true, voice: true })).toBe(
      '{"jobId":"11111111-1111-4111-8111-111111111111","kind":"proxy","ok":true,"seconds":4,"sizeBytes":9,"width":960,"height":540,"computeSeconds":2}',
    );
    expect(callbackBody(job, { ok: false, error: "The voice-over recording has no sound." })).toBe('{"jobId":"11111111-1111-4111-8111-111111111111","kind":"render","ok":false,"error":"The voice-over recording has no sound."}');
    expect(callbackBody({ ...job, kind: "proxy" }, { ok: false, error: "Clip 2 could not be read." })).toBe('{"jobId":"11111111-1111-4111-8111-111111111111","kind":"proxy","ok":false,"error":"Clip 2 could not be read."}');
  });

  it("adds bedSizeBytes, luts and report to a render callback only when the job used them", () => {
    const job = { jobId: "11111111-1111-4111-8111-111111111111", kind: "render" as const };
    const base = { ok: true as const, seconds: 5.2, sizeBytes: 1, width: 1080, height: 1920, computeSeconds: 6.2 };
    const report = { black: [{ from: 0, to: 0.2 }], freeze: [], lufs: -14.2, truePeak: -1.1, sheets: 2 };
    expect(callbackBody(job, { ...base, bedSizeBytes: 5000, luts: true, report })).toMatch(
      /"captionsWidthPct":null,"bedSizeBytes":5000,"luts":true,"report":\{"black":\[\{"from":0,"to":0\.2\}\],"freeze":\[\],"lufs":-14\.2,"truePeak":-1\.1,"sheets":2\}\}$/,
    );
    expect(callbackBody(job, { ...base, luts: false })).not.toMatch(/luts|bedSizeBytes|report/);
    expect(callbackBody(job, base)).toMatch(/"captionsWidthPct":null}$/);
    expect(callbackBody({ ...job, kind: "proxy" }, { ...base, bedSizeBytes: 5, luts: true, report })).not.toMatch(/luts|bedSizeBytes|report/);
  });

  it("builds a transcribe callback from the transcript only", () => {
    const job = { jobId: "33333333-3333-4333-8333-333333333333", kind: "transcribe" as const };
    const segments = [{ from: 0.5, to: 2, text: "Hello there", words: [{ word: "Hello", from: 0.5, to: 1 }, { word: "there", from: 1, to: 2 }] }];
    const body = callbackBody(job, { ok: true, seconds: 4.2, hasAudio: true, meanDb: -22.1, maxDb: -3, text: "Hello there", segments, computeSeconds: 7.5, audioBase64: "AAAA" });
    expect(body).toBe(
      '{"jobId":"33333333-3333-4333-8333-333333333333","kind":"transcribe","ok":true,"seconds":4.2,"hasAudio":true,"meanDb":-22.1,"maxDb":-3,"text":"Hello there",' +
        '"segments":[{"from":0.5,"to":2,"text":"Hello there","words":[{"word":"Hello","from":0.5,"to":1},{"word":"there","from":1,"to":2}]}],"computeSeconds":7.5}',
    );
    expect(callbackBody(job, { ok: true, seconds: 0, hasAudio: false, meanDb: null, maxDb: null, text: "", segments: [], computeSeconds: 1 })).toBe(
      '{"jobId":"33333333-3333-4333-8333-333333333333","kind":"transcribe","ok":true,"seconds":0,"hasAudio":false,"meanDb":null,"maxDb":null,"text":"","segments":[],"computeSeconds":1}',
    );
    expect(callbackBody(job, { ok: false, error: "The transcription service could not read the audio." })).toMatch(/"ok":false,"error":"The transcription/);
  });

  it("signs the raw body so the app's verifier accepts it, and only with the same secret", async () => {
    const body = callbackBody({ jobId: "11111111-1111-4111-8111-111111111111", kind: "proxy" }, { ok: true, seconds: 4, sizeBytes: 9, width: 960, height: 540, computeSeconds: 2 });
    const signature = await signBody("shared-secret", body);
    expect(signature).toBe(signWorkerBody("shared-secret", body));
    expect(isValidWorkerSignature("shared-secret", body, signature)).toBe(true);
    expect(isValidWorkerSignature("other-secret", body, signature)).toBe(false);
    expect(isValidWorkerSignature("shared-secret", `${body} `, signature)).toBe(false);
    expect(SIGNATURE_HEADER).toBe("X-Nekter-Signature");
  });

  it("strips links from messages and caps them", () => {
    expect(safeMessage("ffmpeg failed: Server returned 403 for https://x.r2.cloudflarestorage.com/a.mov?X-Amz-Signature=abc, retry")).toBe("ffmpeg failed: Server returned 403 for [link], retry");
    expect(safeMessage("x".repeat(500))).toHaveLength(200);
  });
});

describe("deliverCallback", () => {
  afterEach(() => vi.unstubAllGlobals());
  const send = async (status: number | Error) => {
    const fetchMock = vi.fn(async () => {
      if (status instanceof Error) throw status;
      return new Response(null, { status });
    });
    vi.stubGlobal("fetch", fetchMock);
    const log: string[] = [];
    const ok = await deliverCallback("https://app.nekter.io/cb", "k", '{"a":1}', (m) => log.push(m));
    return { ok, log, call: fetchMock.mock.calls[0] as unknown as [string, RequestInit] };
  };

  it("POSTs the body with its signature header", async () => {
    const { ok, call } = await send(200);
    expect(ok).toBe(true);
    expect(call[0]).toBe("https://app.nekter.io/cb");
    expect(call[1].method).toBe("POST");
    expect(call[1].body).toBe('{"a":1}');
    expect((call[1].headers as Record<string, string>)[SIGNATURE_HEADER]).toBe(await signBody("k", '{"a":1}'));
  });
  it("retries only 5xx and network errors; a refusal is logged, not retried", async () => {
    expect((await send(500)).ok).toBe(false);
    expect((await send(new Error("x"))).ok).toBe(false);
    const refused = await send(403);
    expect(refused.ok).toBe(true);
    expect(refused.log[0]).toMatch(/403/);
  });
});

describe("pool, retries and instance", () => {
  it("spreads job ids over the runners, the same id always to the same one", () => {
    const names = new Set(Array.from({ length: 200 }, (_, i) => runnerName(`job-${i}-aaaaaaaa`, 3)));
    expect([...names].sort()).toEqual(["runner-0", "runner-1", "runner-2"]);
    expect(runnerName("11111111-1111", 4)).toBe(runnerName("11111111-1111", 4));
    expect(runnerName("x", 0)).toBe("runner-0");
  });
  it("defaults to a 4 vCPU instance and 2 runners, and ignores unknown values", () => {
    expect(instanceType(undefined)).toBe("standard-4");
    expect(instanceType("standard-3")).toBe("standard-3");
    expect(instanceType("huge")).toBe("standard-4");
    expect(poolSize(undefined)).toBe(2);
    expect(poolSize("5")).toBe(5);
    expect(poolSize("0")).toBe(2);
    expect(poolSize("99")).toBe(2);
  });
  it("backs off 2 s, 4 s, 8 s ... to 5 minutes", () => {
    expect([1, 2, 3, 4].map(retryDelayMs)).toEqual([2000, 4000, 8000, 16000]);
    expect(retryDelayMs(30)).toBe(300000);
  });
});

describe("withTimeout", () => {
  afterEach(() => vi.useRealTimers());
  it("resolves with the work's value when it finishes in time, and clears its timer", async () => {
    vi.useFakeTimers();
    const p = withTimeout(new Promise<string>((r) => setTimeout(() => r("ok"), 100)), 1000, () => new Error("late"));
    await vi.advanceTimersByTimeAsync(100);
    await expect(p).resolves.toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("rejects with the given error when the work takes too long", async () => {
    vi.useFakeTimers();
    const p = withTimeout(new Promise<string>(() => undefined), 1000, () => new Error("too slow"));
    const seen = expect(p).rejects.toThrow("too slow");
    await vi.advanceTimersByTimeAsync(1000);
    await seen;
    expect(vi.getTimerCount()).toBe(0);
  });
  it("passes the work's own rejection through and clears its timer", async () => {
    vi.useFakeTimers();
    const p = withTimeout(Promise.reject(new Error("boom")), 1000, () => new Error("late"));
    await expect(p).rejects.toThrow("boom");
    expect(vi.getTimerCount()).toBe(0);
  });
  it("swallows a rejection of the work that arrives after the timeout", async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    let fail!: (e: Error) => void;
    const work = new Promise<string>((_, rej) => (fail = rej));
    const p = withTimeout(work, 1000, () => new Error("too slow"));
    const seen = expect(p).rejects.toThrow("too slow");
    await vi.advanceTimersByTimeAsync(1000);
    await seen;
    fail(new Error("late failure"));
    await vi.advanceTimersByTimeAsync(10);
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
