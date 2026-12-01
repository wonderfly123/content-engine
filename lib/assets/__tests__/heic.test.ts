import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { convertHeicToJpeg, HEIC_TOO_LARGE, isHeicFile, MAX_HEIC_BYTES, type HeicConverter } from "../heic";
import { makeStillPictures, maxPictureBytes } from "../pictures";

/** A real 96x64 HEIC (made with macOS sips), so the pure-JS decoder is exercised for real. */
const REAL_HEIC = Buffer.from("AAAAJGZ0eXBoZWljAAAAAG1pZjFNaVBybWlhZk1pSEJoZWljAAABhW1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAHBpY3QAAAAAAAAAAAAAAAAAAAAAJGRpbmYAAAAcZHJlZgAAAAAAAAABAAAADHVybCAAAAABAAAADnBpdG0AAAAAAAEAAAAjaWluZgAAAAAAAQAAABVpbmZlAgAAAAABAABodmMxAAAAAOVpcHJwAAAAxGlwY28AAAATY29scm5jbHgAAgACAAaAAAAADGNsbGkAywBAAAAAFGlzcGUAAAAAAAAAYAAAAEAAAAAJaXJvdAAAAAAQcGl4aQAAAAADCAgIAAAAcGh2Y0MBA3AAAACwAAAAAAAe8AD8/fj4AAALA6AAAQAXQAEMAf//A3AAAAMAsAAAAwAAAwAecCShAAEAIkIBAQNwAAADALAAAAMAAAMAHqAUIEHBD4h7kWVTcCAgYAiiAAEACUQBwGFyyEBTJAAAABlpcG1hAAAAAAAAAAEAAQaBAgOEBYYAAAAeaWxvYwAAAABEAAABAAEAAAABAAABuQAAAC8AAAABbWRhdAAAAAAAAAA/AAAAKygBr6L2RsV1bbsP/8EXyHEWYz+2VTT//ypiP/pWv/+d3I/0Pm3GCDU2qPw=", "base64");

describe("isHeicFile", () => {
  it("detects HEIC and HEIF by extension, any case", () => {
    for (const name of ["a.heic", "A.HEIC", "IMG_1.Heif", "x.y.heif", "https://r2.test/k/a.HEIC?sig=1"]) expect(isHeicFile({ name })).toBe(true);
    for (const name of ["a.jpg", "heic.png", "a.heic.jpg", "heic", "", null, undefined]) expect(isHeicFile({ name })).toBe(false);
  });
  it("detects them by mime type, with parameters and case", () => {
    for (const mime of ["image/heic", "image/HEIF", "image/heic; charset=binary", "image/heic-sequence"]) expect(isHeicFile({ mime })).toBe(true);
    expect(isHeicFile({ mime: "image/jpeg", name: "a.jpg" })).toBe(false);
    expect(isHeicFile({ mime: "image/jpeg", name: "a.HEIC" })).toBe(true); // a wrong mime does not hide the extension
  });
});

describe("convertHeicToJpeg", () => {
  it("returns the converter's JPEG as a Buffer, asking for JPEG", async () => {
    const converter = vi.fn<HeicConverter>(async () => new Uint8Array([0xff, 0xd8, 0xff]));
    const out = await convertHeicToJpeg(Buffer.from("heic"), converter);
    expect(Buffer.isBuffer(out)).toBe(true);
    expect([...out]).toEqual([0xff, 0xd8, 0xff]);
    expect(converter.mock.calls[0][0]).toMatchObject({ format: "JPEG" });
  });
  it("takes an ArrayBuffer answer too", async () => {
    const out = await convertHeicToJpeg(Buffer.from("h"), async () => new Uint8Array([1, 2]).buffer);
    expect([...out]).toEqual([1, 2]);
  });
  it("refuses a photo over 60 MB without calling the converter", async () => {
    const converter = vi.fn<HeicConverter>();
    await expect(convertHeicToJpeg(Buffer.alloc(MAX_HEIC_BYTES + 1), converter)).rejects.toThrow(HEIC_TOO_LARGE);
    expect(converter).not.toHaveBeenCalled();
  });
  it("turns a decoder failure into a plain message", async () => {
    await expect(convertHeicToJpeg(Buffer.from("junk"), async () => Promise.reject(new Error("ERR_LIBHEIF format not supported")))).rejects.toThrow(/could not be converted/);
  });
});

describe("makeStillPictures", () => {
  it("makes a photo's pictures straight from sharp, and a HEIC's from the converted JPEG", async () => {
    const jpeg = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#c84" } }).jpeg().toBuffer();
    const plain = await makeStillPictures(jpeg, { name: "a.jpg", mime: "image/jpeg" });
    expect(plain).toMatchObject({ width: 3000, height: 2000 });
    expect((await sharp(plain.view).metadata()).width).toBe(1280);
    expect((await sharp(plain.thumb).metadata()).width).toBe(512);

    // heic-convert is real here; the bytes are not HEIC, so the conversion fails with the plain message instead of sharp's decoder error.
    await expect(makeStillPictures(Buffer.from("not a heic"), { name: "a.HEIC" })).rejects.toThrow(/could not be converted/);
  });
  it("converts a real HEIC to pictures with the pure-JS decoder, where sharp alone cannot", async () => {
    await expect(sharp(REAL_HEIC).jpeg().toBuffer()).rejects.toThrow();
    const made = await makeStillPictures(REAL_HEIC, { name: "IMG_1.HEIC", mime: "image/heic" });
    expect(made).toMatchObject({ width: 96, height: 64 });
    expect((await sharp(made.thumb).metadata()).format).toBe("jpeg");
  });
  it("lets a HEIC be larger than other originals", () => {
    expect(maxPictureBytes({ name: "a.heic" })).toBe(MAX_HEIC_BYTES);
    expect(maxPictureBytes({ name: "a.jpg", mime: "image/jpeg" })).toBeLessThan(MAX_HEIC_BYTES);
  });
});
