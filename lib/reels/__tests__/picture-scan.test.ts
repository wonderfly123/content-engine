/** The pure JPEG checks for picture pieces (lib/reels/picture-scan.ts), on small hand-built buffers. */
import { describe, expect, it } from "vitest";
import { JPEG_SCAN_BYTES, PICTURE_RATIO, jpegMetadataMarkers, jpegSize, ratioInRange } from "../picture-scan";

const u16 = (n: number) => Buffer.from([(n >> 8) & 0xff, n & 0xff]);
const segment = (marker: number, body: Buffer) => Buffer.concat([Buffer.from([0xff, marker]), u16(body.length + 2), body]);
const sof = (width: number, height: number, marker = 0xc0) => segment(marker, Buffer.concat([Buffer.from([8]), u16(height), u16(width), Buffer.from([1, 1, 0x11, 0])]));
const jpeg = (...parts: Buffer[]) => Buffer.concat([Buffer.from([0xff, 0xd8]), ...parts, Buffer.from([0xff, 0xda, 0, 2])]);
const jfif = segment(0xe0, Buffer.concat([Buffer.from("JFIF\0"), Buffer.alloc(9)]));

describe("jpegMetadataMarkers", () => {
  it("finds nothing in a clean file", () => {
    expect(jpegMetadataMarkers(jpeg(jfif, sof(1080, 1350)))).toEqual([]);
  });
  it("reports Exif, XMP and IPTC", () => {
    expect(jpegMetadataMarkers(jpeg(segment(0xe1, Buffer.from("Exif\0\0GPS"))))).toEqual(["Exif segment"]);
    expect(jpegMetadataMarkers(jpeg(segment(0xe1, Buffer.from("http://ns.adobe.com/xap/1.0/\0"))))).toEqual(["XMP packet"]);
    expect(jpegMetadataMarkers(jpeg(segment(0xe1, Buffer.from("<x:xmpmeta xmlns:x=\"a\">"))))).toEqual(["XMP packet"]);
    expect(jpegMetadataMarkers(jpeg(segment(0xed, Buffer.from("Photoshop 3.0\0"))))).toEqual(["IPTC block"]);
    expect(jpegMetadataMarkers(jpeg(segment(0xed, Buffer.from("8BIM\x04\x04"))))).toEqual(["IPTC block"]);
  });
  it("reports several at once", () => {
    const both = jpeg(segment(0xe1, Buffer.from("Exif\0\0")), segment(0xe1, Buffer.from("<?xpacket begin")), segment(0xed, Buffer.from("8BIM")));
    expect(jpegMetadataMarkers(both)).toEqual(["Exif segment", "XMP packet", "IPTC block"]);
  });
  it("calls anything that is not a JPEG by that name", () => {
    expect(jpegMetadataMarkers(Buffer.alloc(100, 9))).toEqual(["not a JPEG"]);
    expect(jpegMetadataMarkers(Buffer.alloc(0))).toEqual(["not a JPEG"]);
    expect(jpegMetadataMarkers(Buffer.from([0xff, 0xd8]))).toEqual(["not a JPEG"]);
  });
});

describe("jpegSize", () => {
  it("reads the size from the first frame header, after other segments", () => {
    expect(jpegSize(jpeg(jfif, sof(1080, 1350)))).toEqual({ width: 1080, height: 1350 });
    expect(jpegSize(jpeg(sof(640, 480, 0xc2)))).toEqual({ width: 640, height: 480 });
    expect(jpegSize(jpeg(sof(10, 20, 0xcf)))).toEqual({ width: 10, height: 20 });
  });
  it("skips DHT, JPG and DAC markers that look like frame markers", () => {
    const dht = segment(0xc4, Buffer.alloc(20, 1));
    const dac = segment(0xcc, Buffer.alloc(2, 1));
    expect(jpegSize(jpeg(dht, dac, sof(300, 200)))).toEqual({ width: 300, height: 200 });
  });
  it("walks past fill bytes", () => {
    const fill = Buffer.concat([Buffer.from([0xff, 0xff, 0xff]), Buffer.from([0xe0]), u16(4), Buffer.alloc(2)]);
    expect(jpegSize(Buffer.concat([Buffer.from([0xff, 0xd8]), fill, sof(50, 40)]))).toEqual({ width: 50, height: 40 });
  });
  it("gives null for anything it cannot read, and never throws", () => {
    expect(jpegSize(Buffer.alloc(0))).toBeNull();
    expect(jpegSize(Buffer.alloc(50, 9))).toBeNull();
    expect(jpegSize(jpeg(jfif))).toBeNull(); // no frame header before the scan
    const whole = jpeg(jfif, sof(1080, 1350));
    for (let n = 0; n < whole.length - 10; n += 1) expect(() => jpegSize(whole.subarray(0, n))).not.toThrow();
    expect(jpegSize(whole.subarray(0, whole.length - 15))).toBeNull(); // cut off inside the frame header
    expect(jpegSize(jpeg(sof(0, 100)))).toBeNull(); // zero width
    expect(jpegSize(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01]), Buffer.alloc(20)]))).toBeNull(); // length below 2
    expect(jpegSize(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff]), Buffer.alloc(20)]))).toBeNull(); // length past the end
    expect(jpegSize(Buffer.concat([Buffer.from([0xff, 0xd8, 0x12, 0x34]), Buffer.alloc(20)]))).toBeNull(); // not a marker
    expect(jpegSize(jpeg(segment(0xc0, Buffer.from([8, 0, 1]))))).toBeNull(); // frame header too short
  });
  it("survives random bytes", () => {
    for (let seed = 1; seed < 200; seed += 1) {
      const b = Buffer.alloc(400);
      let x = seed;
      for (let i = 0; i < b.length; i += 1) { x = (x * 1103515245 + 12345) & 0x7fffffff; b[i] = x >> 16; }
      b[0] = 0xff; b[1] = 0xd8;
      expect(() => jpegSize(b)).not.toThrow();
    }
  });
});

describe("picture ratio", () => {
  it("is Instagram's range with 1% of slack", () => {
    expect(PICTURE_RATIO).toEqual({ min: 0.8, max: 1.91 });
    expect(JPEG_SCAN_BYTES).toBe(256 * 1024);
    expect(ratioInRange({ width: 1080, height: 1350 })).toBe(true);
    expect(ratioInRange({ width: 1080, height: 1080 })).toBe(true);
    expect(ratioInRange({ width: 1910, height: 1000 })).toBe(true);
    expect(ratioInRange({ width: 1915, height: 1000 })).toBe(true); // inside the 1% slack
    expect(ratioInRange({ width: 1080, height: 1355 })).toBe(true);
    expect(ratioInRange({ width: 1080, height: 1920 })).toBe(false);
    expect(ratioInRange({ width: 2000, height: 1000 })).toBe(false);
    expect(ratioInRange({ width: 0, height: 10 })).toBe(false);
  });
});
