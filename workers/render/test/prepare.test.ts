/**
 * The `prepare` job: strict validation, what the first bytes of a picture say it is, a JPEG's Exif orientation and the
 * filters that turn it upright, the ffmpeg arguments (upright, scaled to fill, cropped around the focus, no metadata,
 * local file only), and the callback body as the app reads it (lib/media/render-worker.ts prepareCallbackSchema).
 */
import { describe, expect, it } from "vitest";
import { prepareCallbackSchema } from "@/lib/media/render-worker";
import { callbackBody, validateJob, type PrepareJob } from "../src/contract.ts";
import { exifOrientation, orientationFilter, prepareArgs, preparedSizeOk, sniffImage } from "../src/prepare.ts";
import { cleanResult } from "../src/result.ts";

const GET = "https://acct.r2.cloudflarestorage.com/b/ws/reels/r/incoming-u.heic?X-Amz-Signature=abc";
const PUT = "https://acct.r2.cloudflarestorage.com/b/ws/reels/r/v1-j/slide-04.jpg?X-Amz-Signature=def";
const job = (over: Record<string, unknown> = {}) => ({
  kind: "prepare", jobId: "44444444-4444-4444-8444-444444444444", width: 1080, height: 1350, source: { url: GET }, focus: { x: 0.25, y: 0.5 },
  output: { url: PUT, contentType: "image/jpeg" }, callbackUrl: "https://app.nekter.io/api/media/render", ...over,
});
const error = (raw: unknown) => {
  const v = validateJob(raw);
  return v.ok ? null : v.error;
};

describe("validateJob: prepare", () => {
  it("accepts the job and keeps only its fields; the focus defaults to the centre", () => {
    const v = validateJob(job({ extra: 1 }));
    expect(v.ok).toBe(true);
    const j = (v as { job: PrepareJob }).job;
    expect(Object.keys(j).sort()).toEqual(["callbackUrl", "focus", "height", "jobId", "kind", "output", "source", "width"]);
    expect(j).toMatchObject({ width: 1080, height: 1350, source: { url: GET }, focus: { x: 0.25, y: 0.5 }, output: { url: PUT, contentType: "image/jpeg" } });
    const centred = validateJob(job({ focus: undefined }));
    expect((centred as { job: PrepareJob }).job.focus).toEqual({ x: 0.5, y: 0.5 });
  });

  it("refuses anything outside the contract with a plain sentence", () => {
    expect(error(job({ width: 1920 }))).toBe('"width" must be 1080.');
    expect("job" in validateJob(job({ height: 1920 }))).toBe(true);
    for (const height of [1351, 1919, 1921]) expect(error(job({ height }))).toMatch(/from 566 to 1350, or 1920 for a Story/);
    expect(error(job({ height: 700.5 }))).toMatch(/height/);
    expect(error(job({ source: { url: "http://x.example.com/a.jpg" } }))).toBe('"source.url" must be an https link.');
    expect(error(job({ source: { url: "https://localhost/a.jpg" } }))).toBe('"source.url" must be an https link.');
    expect(error(job({ focus: { x: 1.2, y: 0.5 } }))).toBe('"focus" needs "x" and "y" from 0 to 1.');
    expect(error(job({ focus: { x: "0.5", y: 0.5 } }))).toMatch(/focus/);
    expect(error(job({ output: { url: PUT, contentType: "image/png" } }))).toMatch(/image\/jpeg/);
    expect(error(job({ output: undefined }))).toMatch(/output/);
  });
});

const bytes = (...parts: Array<number[] | string>): Uint8Array =>
  new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));

/** A JPEG start with an Exif APP1 segment carrying this orientation, in either byte order. */
function exifJpeg(orientation: number, little = false): Uint8Array {
  const u16 = (n: number) => (little ? [n & 0xff, n >> 8] : [n >> 8, n & 0xff]);
  const u32 = (n: number) => (little ? [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24] : [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]);
  const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(2),
    ...u16(0x010f), ...u16(2), ...u32(4), ...u32(0), // Make, ignored
    ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0,
    ...u32(0)];
  const app1 = [...bytes("Exif", [0, 0])], body = [...app1, ...tiff];
  return bytes([0xff, 0xd8], [0xff, 0xe0, 0x00, 0x04, 0x00, 0x00], [0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff], body, [0xff, 0xda]);
}

describe("reading a picture's first bytes", () => {
  it("tells JPEG, PNG, WebP and HEIC apart and refuses anything else", () => {
    expect(sniffImage(bytes([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(sniffImage(bytes([0x89], "PNG", [0x0d, 0x0a, 0x1a, 0x0a]))).toBe("png");
    expect(sniffImage(bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 "))).toBe("webp");
    expect(sniffImage(bytes([0, 0, 0, 24], "ftypheic", [0, 0, 0, 0], "mif1heic"))).toBe("heif");
    expect(sniffImage(bytes([0, 0, 0, 24], "ftypavif", [0, 0, 0, 0], "mif1miaf"))).toBe("heif");
    expect(sniffImage(bytes([0, 0, 0, 20], "ftypisom", [0, 0, 0, 0], "mp41"))).toBeNull();
    expect(sniffImage(bytes("GIF89a"))).toBeNull();
    expect(sniffImage(bytes("<svg"))).toBeNull();
    expect(sniffImage(new Uint8Array(0))).toBeNull();
  });

  it("reads a JPEG's Exif orientation in both byte orders, and 1 for none or a broken file", () => {
    for (const o of [1, 3, 6, 8]) {
      expect(exifOrientation(exifJpeg(o))).toBe(o);
      expect(exifOrientation(exifJpeg(o, true))).toBe(o);
    }
    expect(exifOrientation(exifJpeg(9))).toBe(1);
    expect(exifOrientation(bytes([0xff, 0xd8, 0xff, 0xda]))).toBe(1);
    expect(exifOrientation(exifJpeg(6).subarray(0, 30))).toBe(1);
    expect(exifOrientation(bytes([0x89], "PNG"))).toBe(1);
  });

  it("turns each orientation upright", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(orientationFilter)).toEqual([null, "hflip", "hflip,vflip", "vflip", "transpose=0", "transpose=1", "transpose=3", "transpose=2"]);
  });
});

describe("prepareArgs", () => {
  it("reads only the local file, turns it upright, fills the frame around the focus and drops every piece of metadata", () => {
    const args = prepareArgs("/tmp/j/source", { width: 1080, height: 1350, focus: { x: 0.25, y: 0.5 } }, 6, "/tmp/j/slide.jpg");
    expect(args.slice(args.indexOf("-protocol_whitelist"), args.indexOf("-protocol_whitelist") + 2)).toEqual(["-protocol_whitelist", "file"]);
    expect(args.indexOf("-noautorotate")).toBeLessThan(args.indexOf("-i"));
    expect(args[args.indexOf("-i") + 1]).toBe("/tmp/j/source");
    expect(args[args.indexOf("-vf") + 1]).toBe("transpose=1,scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350:(iw-1080)*0.25:(ih-1350)*0.5,setsar=1,format=yuvj420p");
    expect(args).toEqual(expect.arrayContaining(["-map_metadata", "-1", "-frames:v", "1", "-q:v", "2", "+bitexact"]));
    expect(args.at(-1)).toBe("/tmp/j/slide.jpg");
    expect(args.join(" ")).not.toMatch(/https?:/);
    const wide = prepareArgs("in.png", { width: 1080, height: 566, focus: { x: 0.5, y: 1 / 3 } }, 1, "out.jpg");
    expect(wide[wide.indexOf("-vf") + 1]).toBe("scale=1080:566:force_original_aspect_ratio=increase,crop=1080:566:(iw-1080)*0.5:(ih-566)*0.3333,setsar=1,format=yuvj420p");
  });
});

describe("prepare with `whole`", () => {
  it("is kept only when true and refused when it is anything else", () => {
    expect((validateJob(job({ whole: true })) as { job: PrepareJob }).job.whole).toBe(true);
    expect("whole" in (validateJob(job()) as { job: PrepareJob }).job).toBe(false);
    expect(error(job({ whole: "yes" }))).toBe('"whole" must be true when it is sent.');
  });
  it("keeps the whole picture, scaled to cover the frame, a side past 4096 cut from the centre (even sizes)", () => {
    const args = prepareArgs("/tmp/j/source", { width: 1080, height: 1350, focus: { x: 0.25, y: 0.5 }, whole: true }, 6, "/tmp/j/slide.jpg");
    expect(args[args.indexOf("-vf") + 1]).toBe("transpose=1,scale=1080:1350:force_original_aspect_ratio=increase,crop='trunc(min(iw,4096)/2)*2':'trunc(min(ih,4096)/2)*2',setsar=1,format=yuvj420p");
    expect(args).toEqual(expect.arrayContaining(["-map_metadata", "-1", "-noautorotate"]));
  });
  it("checks the made size: exactly the frame, or (whole) covering it with no side over 4096", () => {
    expect(preparedSizeOk({ width: 1080, height: 1350 }, 1080, 1350)).toBe(true);
    expect(preparedSizeOk({ width: 1080, height: 1350 }, 1080, 1440)).toBe(false);
    expect(preparedSizeOk({ width: 1080, height: 1350, whole: true }, 2400, 1350)).toBe(true);
    expect(preparedSizeOk({ width: 1080, height: 1350, whole: true }, 1080, 1080)).toBe(false);
    expect(preparedSizeOk({ width: 1080, height: 1350, whole: true }, 4098, 1350)).toBe(false);
  });
});

describe("the prepare result and callback", () => {
  it("is cleaned like a pictures result and reads as the app's prepare callback", () => {
    const result = cleanResult({ ok: true, pictures: [{ sizeBytes: 123456, width: 1080, height: 1350 }], computeSeconds: 1.5 });
    const body = JSON.parse(callbackBody({ jobId: "44444444-4444-4444-8444-444444444444", kind: "prepare" }, result));
    expect(body).toEqual({ jobId: "44444444-4444-4444-8444-444444444444", kind: "prepare", ok: true, pictures: [{ sizeBytes: 123456, width: 1080, height: 1350 }], computeSeconds: 1.5 });
    expect(prepareCallbackSchema.safeParse(body).success).toBe(true);
    const failed = JSON.parse(callbackBody({ jobId: "44444444-4444-4444-8444-444444444444", kind: "prepare" }, { ok: false, error: "The picture is not a JPEG, PNG, HEIC or WebP file." }));
    expect(prepareCallbackSchema.safeParse(failed).success).toBe(true);
  });
});
