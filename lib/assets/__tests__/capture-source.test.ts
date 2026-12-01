import { describe, expect, it } from "vitest";
import { makeFromImageHead, makeFromTags, sourceForMake } from "../capture-source";

/** A minimal EXIF TIFF block: one IFD0 entry, Make. */
function tiff(make: string, order: "II" | "MM" = "MM"): Buffer {
  const le = order === "II";
  const text = Buffer.from(`${make}\0`, "latin1");
  const buf = Buffer.alloc(8 + 2 + 12 + 4 + text.length);
  buf.write(order, 0, "latin1");
  (le ? buf.writeUInt16LE : buf.writeUInt16BE).call(buf, 42, 2);
  (le ? buf.writeUInt32LE : buf.writeUInt32BE).call(buf, 8, 4);
  (le ? buf.writeUInt16LE : buf.writeUInt16BE).call(buf, 1, 8);
  (le ? buf.writeUInt16LE : buf.writeUInt16BE).call(buf, 0x010f, 10);
  (le ? buf.writeUInt16LE : buf.writeUInt16BE).call(buf, 2, 12);
  (le ? buf.writeUInt32LE : buf.writeUInt32BE).call(buf, text.length, 14);
  (le ? buf.writeUInt32LE : buf.writeUInt32BE).call(buf, 8 + 2 + 12 + 4, 18);
  text.copy(buf, 26);
  return buf;
}

describe("sourceForMake", () => {
  it.each([
    ["Apple", "iphone"], ["apple", "iphone"], ["APPLE", "iphone"],
    ["SONY", "pro_camera"], ["Canon", "pro_camera"], ["NIKON CORPORATION", "pro_camera"], ["FUJIFILM", "pro_camera"], ["Panasonic", "pro_camera"],
    ["Blackmagic Design", "pro_camera"], ["RED Digital Cinema", "pro_camera"], ["DJI", "pro_camera"], ["GoPro", "pro_camera"], ["Leica Camera AG", "pro_camera"],
  ])("%s is %s", (make, source) => expect(sourceForMake(make)).toBe(source));

  it.each([[null], [undefined], [""], ["samsung"], ["Google"], ["Redmi"], ["Xiaomi"], ["Applebee"]])("%s says nothing, so the folder rule decides", (make) => expect(sourceForMake(make)).toBeNull());
});

describe("makeFromTags (ffprobe container tags)", () => {
  it("reads Apple's quicktime key and a plain make, from any tag set", () => {
    expect(makeFromTags({ "com.apple.quicktime.make": "Apple", "com.apple.quicktime.model": "iPhone 15" })).toBe("Apple");
    expect(makeFromTags(undefined, { encoder: "x" }, { Make: "Canon" })).toBe("Canon");
    expect(makeFromTags({ major_brand: "qt" })).toBeNull();
  });
});

describe("makeFromImageHead (EXIF Make)", () => {
  it("reads it from a JPEG's Exif block in either byte order", () => {
    for (const order of ["MM", "II"] as const) {
      const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x40]), Buffer.from("Exif\0\0", "latin1"), tiff("Apple", order), Buffer.alloc(50)]);
      expect(makeFromImageHead(jpeg)).toBe("Apple");
    }
  });
  it("reads it from a HEIC, where the Exif item is a bare TIFF block", () => {
    const heic = Buffer.concat([Buffer.from("....ftypheic....meta....", "latin1"), Buffer.alloc(4), tiff("SONY"), Buffer.alloc(100)]);
    expect(makeFromImageHead(heic)).toBe("SONY");
  });
  it("is null for a file with no EXIF, junk, or a truncated block", () => {
    expect(makeFromImageHead(Buffer.from("not an image at all"))).toBeNull();
    expect(makeFromImageHead(Buffer.alloc(0))).toBeNull();
    expect(makeFromImageHead(Buffer.concat([Buffer.from("Exif\0\0MM\0*", "latin1"), Buffer.from([0, 0, 0, 8, 0, 9])]))).toBeNull();
  });
});
