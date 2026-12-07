/**
 * The `pictures` job: strict validation, the ffmpeg arguments for one picture (1080 x 1350, the text laid out over the
 * 4:5 frame exactly as the opening text is over the video, words only through textfile=), the result cleaned the same
 * way, and the callback body as the app reads it (lib/media/render-worker.ts picturesCallbackSchema).
 */
import { describe, expect, it } from "vitest";
import { picturesCallbackSchema } from "@/lib/media/render-worker";
import { callbackBody, validateJob, type PicturesJob } from "../src/contract.ts";
import { pictureArgs, MAX_PICTURES } from "../src/pictures.ts";
import { cleanResult } from "../src/result.ts";
import { baselinePxOf, fontPxOf, layoutPictureText, layoutText, linePxOf, PICTURE_FRAME_HEIGHT } from "../src/text.ts";

const GET = "https://acct.r2.cloudflarestorage.com/b/ws/reels/r/v1-u/slide-01.jpg?X-Amz-Signature=abc";
const PUT = "https://acct.r2.cloudflarestorage.com/b/ws/reels/r/v1-j/slide-01.jpg?X-Amz-Signature=def";
const slide = (over: Record<string, unknown> = {}) => ({ url: GET, text: { value: "Book your party", x: 50, y: 15 }, output: { url: PUT, contentType: "image/jpeg" }, ...over });
const job = (over: Record<string, unknown> = {}) => ({
  kind: "pictures", jobId: "33333333-3333-4333-8333-333333333333", height: 1350, slides: [slide()], callbackUrl: "https://app.nekter.io/api/media/render", ...over,
});
const error = (raw: unknown) => {
  const v = validateJob(raw);
  return v.ok ? null : v.error;
};

describe("validateJob: pictures", () => {
  it("accepts the job, keeps only its fields and fills the house look for what it leaves out", () => {
    const v = validateJob(job({ extra: 1, slides: [slide({ junk: 1 }), slide({ text: { value: "  Two\nlines ", x: 30, y: 80, sizePct: 9, widthPct: 60, color: "#ffffff" } })] }));
    expect(v.ok).toBe(true);
    const j = (v as { job: PicturesJob }).job;
    expect(Object.keys(j)).toEqual(["kind", "jobId", "height", "slides", "callbackUrl"]);
    expect(j.slides[0]).toEqual({ url: GET, text: { value: "Book your party", x: 50, y: 15, sizePct: 7, widthPct: 88, color: "#E3A838" }, output: { url: PUT, contentType: "image/jpeg" } });
    expect(j.slides[1].text).toEqual({ value: "Two\nlines", x: 30, y: 80, sizePct: 9, widthPct: 60, color: "#FFFFFF" });
  });

  it("refuses anything outside the contract with a plain sentence", () => {
    expect(error(job({ height: 1920 }))).toMatch(/"height" must be a whole number of pixels from 566 to 1350/);
    expect(error(job({ height: 1350.5 }))).toMatch(/height/);
    expect(error(job({ slides: [] }))).toBe(`"slides" must hold 1 to ${MAX_PICTURES} pictures.`);
    expect(error(job({ slides: Array.from({ length: 11 }, () => slide()) }))).toMatch(/1 to 10/);
    expect(error(job({ slides: [slide({ url: "http://x.example.com/a.jpg" })] }))).toBe("Picture 1 needs an https url.");
    expect(error(job({ slides: [slide({ output: { url: PUT, contentType: "image/png" } })] }))).toMatch(/image\/jpeg/);
    expect(error(job({ slides: [slide({ text: null })] }))).toMatch(/needs "text"/);
    expect(error(job({ slides: [slide({ text: { value: "", x: 50, y: 15 } })] }))).toMatch(/1 to 120 characters/);
    expect(error(job({ slides: [slide({ text: { value: "x".repeat(121), x: 50, y: 15 } })] }))).toMatch(/1 to 120 characters/);
    expect(error(job({ slides: [slide({ text: { value: "a\u0007b", x: 50, y: 15 } })] }))).toMatch(/line breaks/);
    expect(error(job({ slides: [slide({ text: { value: "a", x: 95, y: 15 } })] }))).toMatch(/"text.x" must be from 10 to 90/);
    expect(error(job({ slides: [slide({ text: { value: "a", x: 50, y: 2 } })] }))).toMatch(/"text.y" must be from 5 to 95/);
    expect(error(job({ slides: [slide({ text: { value: "a", x: 50, y: 15, sizePct: 20 } })] }))).toMatch(/sizePct/);
    expect(error(job({ slides: [slide({ text: { value: "a", x: 50, y: 15, widthPct: 10 } })] }))).toMatch(/widthPct/);
    expect(error(job({ slides: [slide({ text: { value: "a", x: 50, y: 15, color: "red" } })] }))).toMatch(/colour like #E3A838/);
    expect(error(job({ callbackUrl: undefined }))).toBe('"callbackUrl" must be an https link.');
  });
});

describe("pictureArgs", () => {
  const files = ["/tmp/x/picture01-0.txt", "/tmp/x/picture01-1.txt"];

  it("fills 1080 x 1350, draws each line from its own file and writes a clean JPEG at quality 2", () => {
    const layout = layoutPictureText({ value: "Book your birthday party now at the arena", x: 50, y: 15, sizePct: 7, widthPct: 88, color: "#FFFFFF" }, 1350);
    const args = pictureArgs(GET, 1350, { layout, files: files.slice(0, layout.lines.length), fontFile: "/f.otf", shotStart: 0 }, "/tmp/x/picture01.jpg");
    const vf = args[args.indexOf("-vf") + 1];
    expect(vf.startsWith("scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350,setsar=1,drawtext=")).toBe(true);
    expect(vf).toContain("textfile='/tmp/x/picture01-0.txt'");
    expect(vf).toContain("fontcolor=0xFFFFFF");
    expect(vf).not.toContain("Book");
    expect(args.slice(args.indexOf("-q:v"), args.indexOf("-q:v") + 2)).toEqual(["-q:v", "2"]);
    expect(args).toContain("-map_metadata");
    expect(args.join(" ")).toContain("-fflags +bitexact -flags:v +bitexact");
    expect(args.slice(args.indexOf("-i"), args.indexOf("-i") + 2)).toEqual(["-i", GET]);
    expect(args[args.length - 1]).toBe("/tmp/x/picture01.jpg");
  });

  it("lays the text out on the 1350 tall frame: centred on y% of the picture, sizes in percent of the 1080 width", () => {
    const text = { value: "One line", x: 40, y: 50, sizePct: 7, widthPct: 88, color: "#E3A838" };
    const picture = layoutPictureText(text);
    expect(PICTURE_FRAME_HEIGHT).toBe(1350);
    const font = fontPxOf(7);
    expect(picture.fontPx).toBe(font);
    expect(picture.cx).toBe(432);
    expect(picture.lines).toEqual([{ text: "One line", baseline: Math.round(675 - linePxOf(font) / 2 + baselinePxOf(font)) }]);
    // The same words on the video's 1920 frame wrap the same, only the height differs.
    const video = layoutText({ ...text, seconds: 3 }, 10);
    expect(video.lines.map((l) => l.text)).toEqual(picture.lines.map((l) => l.text));
    expect(video.lines[0].baseline - picture.lines[0].baseline).toBe(Math.round(960 - 675));
    // A shorter picture (1.91:1) is laid out on its own height.
    expect(layoutPictureText(text, 566).lines[0].baseline).toBe(Math.round(283 - linePxOf(font) / 2 + baselinePxOf(font)));
  });

  it("draws the still's one frame (t = 0)", () => {
    const layout = layoutPictureText({ value: "Hi", x: 50, y: 50 });
    const vf = pictureArgs(GET, 1350, { layout, files: files.slice(0, 1), fontFile: "/f.otf", shotStart: 0 }, "/o.jpg");
    expect(vf[vf.indexOf("-vf") + 1]).toContain("enable='lt(t,1.000)'");
  });
});

describe("pictures result and callback", () => {
  const done = { ok: true as const, pictures: [{ sizeBytes: 123456, width: 1080, height: 1350 }], computeSeconds: 2.4 };

  it("cleans the result to its known fields", () => {
    expect(cleanResult({ ...done, pictures: [{ ...done.pictures[0], junk: 1 } as never], extra: "x" } as never)).toEqual(done);
  });

  it("sends a body the app reads, and a failure as a plain sentence", () => {
    const j = { jobId: "33333333-3333-4333-8333-333333333333", kind: "pictures" as const };
    const body = JSON.parse(callbackBody(j, done));
    expect(body).toEqual({ jobId: j.jobId, kind: "pictures", ok: true, pictures: done.pictures, computeSeconds: 2.4 });
    expect(picturesCallbackSchema.safeParse(body).success).toBe(true);
    const failed = JSON.parse(callbackBody(j, { ok: false, error: "Picture 1 could not be read or drawn." }));
    expect(picturesCallbackSchema.safeParse(failed).success).toBe(true);
  });
});
