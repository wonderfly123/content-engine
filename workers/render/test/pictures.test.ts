/**
 * The `pictures` job: strict validation, the ffmpeg arguments for one picture (1080 x 1350, the text laid out over the
 * 4:5 frame exactly as the opening text is over the video, words only through textfile=), the result cleaned the same
 * way, and the callback body as the app reads it (lib/media/render-worker.ts picturesCallbackSchema).
 */
import { describe, expect, it } from "vitest";
import { picturesCallbackSchema } from "@/lib/media/render-worker";
import { callbackBody, validateJob, type PicturesJob } from "../src/contract.ts";
import { cropRect, pictureArgs, MAX_PICTURES } from "../src/pictures.ts";
import { cropRect as appCropRect } from "@/lib/reels/slide-frame";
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
    // 1920 is a Story's frame and the only height past 4:5.
    expect("job" in validateJob(job({ height: 1920 }))).toBe(true);
    for (const height of [1351, 1919, 1921]) expect(error(job({ height }))).toMatch(/from 566 to 1350, or 1920 for a Story/);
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

describe("validateJob: pictures with a crop", () => {
  const crop = { zoom: 2, x: 0.4, y: 0.6 };
  const first = (raw: unknown) => ((validateJob(raw) as { job: PicturesJob }).job.slides[0]);
  it("takes a crop with text, or a crop alone with no text", () => {
    expect(first(job({ slides: [slide({ crop, junk: 1 })] }))).toEqual({ url: GET, text: { value: "Book your party", x: 50, y: 15, sizePct: 7, widthPct: 88, color: "#E3A838" }, crop, output: { url: PUT, contentType: "image/jpeg" } });
    const only = first(job({ slides: [{ url: GET, crop: { ...crop, extra: 1 }, output: { url: PUT, contentType: "image/jpeg" } }] }));
    expect(only).toEqual({ url: GET, crop, output: { url: PUT, contentType: "image/jpeg" } });
    expect("text" in only).toBe(false);
  });
  it("a slide still needs text or a crop, and a null text is not a missing one", () => {
    expect(error(job({ slides: [{ url: GET, output: { url: PUT, contentType: "image/jpeg" } }] }))).toMatch(/needs "text"/);
    expect(error(job({ slides: [slide({ text: null, crop })] }))).toMatch(/needs "text"/);
  });
  it("refuses a crop outside the contract with a plain sentence", () => {
    expect(error(job({ slides: [slide({ crop: { ...crop, zoom: 0.9 } })] }))).toBe('Picture 1: "crop.zoom" must be from 1 to 3.');
    expect(error(job({ slides: [slide({ crop: { ...crop, zoom: 3.5 } })] }))).toMatch(/crop.zoom/);
    expect(error(job({ slides: [slide({ crop: { ...crop, x: 1.2 } })] }))).toBe('Picture 1: "crop.x" must be from 0 to 1.');
    expect(error(job({ slides: [slide({ crop: { ...crop, y: -0.1 } })] }))).toMatch(/crop.y/);
    expect(error(job({ slides: [slide({ crop: "big" })] }))).toMatch(/"crop" needs/);
    expect(error(job({ slides: [slide({ crop: { zoom: "2", x: 0.5, y: 0.5 } })] }))).toMatch(/crop.zoom/);
  });
});

describe("cropRect: the same numbers as the app's lib/reels/slide-frame.ts", () => {
  const cases: Array<[{ zoom: number; x: number; y: number }, number, number, { left: number; top: number; w: number; h: number }]> = [
    [{ zoom: 2, x: 0.5, y: 0.5 }, 1080, 1350, { left: 270, top: 338, w: 540, h: 676 }],
    [{ zoom: 3, x: 0, y: 1 }, 1080, 1350, { left: 0, top: 900, w: 360, h: 450 }],
    [{ zoom: 1.5, x: 0.5, y: 0.25 }, 1080, 1350, { left: 180, top: 0, w: 720, h: 900 }],
    [{ zoom: 1.7, x: 0.3, y: 0.7 }, 1080, 1350, { left: 6, top: 548, w: 636, h: 794 }],
    [{ zoom: 2, x: 0.5, y: 0.5 }, 1080, 566, { left: 270, top: 142, w: 540, h: 284 }],
  ];
  it.each(cases)("%j on %ix%i", (crop, w, h, want) => {
    expect(cropRect(crop, w, h)).toEqual(want);
    expect(appCropRect(crop, w, h)).toEqual(want);
  });
  it("agrees with the app across a grid of zooms and centres", () => {
    for (let zoom = 1.1; zoom <= 3.0001; zoom += 0.1) {
      for (const x of [0, 0.13, 0.5, 0.77, 1]) {
        for (const y of [0, 0.31, 0.5, 0.9, 1]) {
          const c = { zoom: Math.round(zoom * 10) / 10, x, y };
          expect(cropRect(c, 1080, 1350)).toEqual(appCropRect(c, 1080, 1350));
          expect(cropRect(c, 1080, 566)).toEqual(appCropRect(c, 1080, 566));
          // A photo Story's frame, on a picture that fills it and on wider and taller ones.
          expect(cropRect(c, 1080, 1920)).toEqual(appCropRect(c, 1080, 1920));
          for (const picture of [{ width: 2400, height: 1920 }, { width: 3000, height: 4096 }]) {
            expect(cropRect(c, 1080, 1920, picture)).toEqual(appCropRect(c, 1080, 1920, picture));
          }
        }
      }
    }
  });
  it("is the whole picture at zoom 1", () => {
    expect(cropRect({ zoom: 1, x: 0.2, y: 0.2 }, 1080, 1350)).toEqual({ left: 0, top: 0, w: 1080, h: 1350 });
  });
});

describe("pictureArgs", () => {
  it("zooms first (the crop rectangle, scaled back to the full size), then draws the text", () => {
    const layout = layoutPictureText({ value: "Hi", x: 50, y: 50 }, 1350);
    const args = pictureArgs(GET, 1350, { layout, files: ["/t.txt"], fontFile: "/f.otf", shotStart: 0 }, "/o.jpg", { zoom: 2, x: 0.5, y: 0.5 });
    const vf = args[args.indexOf("-vf") + 1];
    expect(vf.startsWith("scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350,crop=540:676:270:338,scale=1080:1350:flags=lanczos,setsar=1,drawtext=")).toBe(true);
  });
  it("a zoom with no text has no drawtext, and no zoom or zoom 1 leaves the picture as it was", () => {
    const vf = (args: string[]) => args[args.indexOf("-vf") + 1];
    expect(vf(pictureArgs(GET, 566, null, "/o.jpg", { zoom: 3, x: 0.5, y: 0.5 }))).toBe("scale=1080:566:force_original_aspect_ratio=increase,crop=1080:566,crop=360:188:360:190,scale=1080:566:flags=lanczos,setsar=1");
    expect(vf(pictureArgs(GET, 1350, null, "/o.jpg"))).toBe("scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350,setsar=1");
    expect(vf(pictureArgs(GET, 1350, null, "/o.jpg", { zoom: 1, x: 0.5, y: 0.5 }))).toBe("scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350,setsar=1");
  });
});

describe("pictureArgs (text)", () => {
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

describe("pictures result and callback: cropped", () => {
  const j = { jobId: "33333333-3333-4333-8333-333333333333", kind: "pictures" as const };
  it("keeps `cropped` when it is true and drops it otherwise, and the app reads it", () => {
    const done = { ok: true as const, pictures: [{ sizeBytes: 5, width: 1080, height: 1350, cropped: true }, { sizeBytes: 6, width: 1080, height: 1350, cropped: false, junk: 1 }], computeSeconds: 1 };
    const clean = cleanResult(done as never);
    expect(clean).toEqual({ ok: true, pictures: [{ sizeBytes: 5, width: 1080, height: 1350, cropped: true }, { sizeBytes: 6, width: 1080, height: 1350 }], computeSeconds: 1 });
    const parsed = picturesCallbackSchema.safeParse(JSON.parse(callbackBody(j, clean as never)));
    expect(parsed.success && parsed.data.ok && parsed.data.pictures[0].cropped).toBe(true);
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

describe("a whole picture of another shape (`picture`)", () => {
  const F = { width: 1080, height: 1350 };
  const first = (raw: unknown) => ((validateJob(raw) as { job: PicturesJob }).job.slides[0]);
  it("takes `picture` with a crop, centres a missing crop, and refuses a bad size", () => {
    const only = first(job({ slides: [{ url: GET, crop: { zoom: 1, x: 0.7, y: 0.5 }, picture: { width: 2400, height: 1350, junk: 1 }, output: { url: PUT, contentType: "image/jpeg" } }] }));
    expect(only).toEqual({ url: GET, crop: { zoom: 1, x: 0.7, y: 0.5 }, picture: { width: 2400, height: 1350 }, output: { url: PUT, contentType: "image/jpeg" } });
    expect(first(job({ slides: [{ url: GET, picture: { width: 1080, height: 1440 }, output: { url: PUT, contentType: "image/jpeg" } }] })).crop).toEqual({ zoom: 1, x: 0.5, y: 0.5 });
    expect(error(job({ slides: [slide({ picture: { width: 0, height: 1350 } })] }))).toBe('Picture 1: "picture" needs "width" and "height", whole numbers of pixels from 2 to 8192.');
    expect(error(job({ slides: [slide({ picture: { width: 2400.5, height: 1350 } })] }))).toMatch(/"picture"/);
  });
  it("cuts the crop straight from the whole picture, then scales it to the frame", () => {
    const vf = (args: string[]) => args[args.indexOf("-vf") + 1];
    expect(vf(pictureArgs(GET, 1350, null, "/o.jpg", { zoom: 1, x: 0.5, y: 0.5 }, { width: 2400, height: 1350 }))).toBe("scale=2400:1350,crop=1080:1350:660:0,scale=1080:1350:flags=lanczos,setsar=1");
    expect(vf(pictureArgs(GET, 1350, null, "/o.jpg", { zoom: 2, x: 0.5, y: 0.5 }, { width: 1080, height: 1440 }))).toBe("scale=1080:1440,crop=540:676:270:382,scale=1080:1350:flags=lanczos,setsar=1");
    const layout = layoutPictureText({ value: "Hi", x: 50, y: 50 }, 1080);
    const withText = vf(pictureArgs(GET, 1080, { layout, files: ["/t.txt"], fontFile: "/f.otf", shotStart: 0 }, "/o.jpg", { zoom: 1, x: 0.5, y: 0.5 }, { width: 1440, height: 1080 }));
    expect(withText.startsWith("scale=1440:1080,crop=1080:1080:180:0,scale=1080:1080:flags=lanczos,setsar=1,drawtext=")).toBe(true);
  });
  it("same-shape slides keep exactly the old arguments", () => {
    const vf = (args: string[]) => args[args.indexOf("-vf") + 1];
    expect(vf(pictureArgs(GET, 1350, null, "/o.jpg", { zoom: 2, x: 0.5, y: 0.5 }))).toBe("scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350,crop=540:676:270:338,scale=1080:1350:flags=lanczos,setsar=1");
  });
  it("agrees with the app's cropRect for a 3:4 portrait and a 16:9 landscape in a 4:5 frame, centred and moved, at every zoom", () => {
    expect(cropRect(null, 1080, 1440, F)).toEqual({ left: 0, top: 46, w: 1080, h: 1350 });
    expect(cropRect({ zoom: 1, x: 0.7, y: 0.5 }, 2400, 1350, F)).toEqual({ left: 1140, top: 0, w: 1080, h: 1350 });
    for (const pic of [{ width: 1080, height: 1440 }, { width: 2400, height: 1350 }, { width: 4096, height: 1350 }, { width: 1080, height: 4096 }]) {
      for (let zoom = 1; zoom <= 3.0001; zoom += 0.1) {
        for (const x of [0, 0.13, 0.5, 0.77, 1]) {
          for (const y of [0, 0.31, 0.5, 0.9, 1]) {
            const c = { zoom: Math.round(zoom * 10) / 10, x, y };
            expect(cropRect(c, pic.width, pic.height, F)).toEqual(appCropRect(c, pic.width, pic.height, F));
            expect(cropRect(c, pic.width, pic.height, { width: 1080, height: 566 })).toEqual(appCropRect(c, pic.width, pic.height, { width: 1080, height: 566 }));
          }
        }
      }
    }
  });
  it("says `fitted` for a slide with `picture`, and the app reads it", () => {
    const j = { jobId: "33333333-3333-4333-8333-333333333333", kind: "pictures" as const };
    const clean = cleanResult({ ok: true, pictures: [{ sizeBytes: 5, width: 1080, height: 1350, cropped: true, fitted: true }, { sizeBytes: 6, width: 1080, height: 1350, fitted: "yes" }], computeSeconds: 1 } as never);
    expect(clean).toEqual({ ok: true, pictures: [{ sizeBytes: 5, width: 1080, height: 1350, cropped: true, fitted: true }, { sizeBytes: 6, width: 1080, height: 1350 }], computeSeconds: 1 });
    const parsed = picturesCallbackSchema.safeParse(JSON.parse(callbackBody(j, clean as never)));
    expect(parsed.success && parsed.data.ok && parsed.data.pictures[0].fitted).toBe(true);
  });
});
