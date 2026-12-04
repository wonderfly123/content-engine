/**
 * The server's checks on a picture piece's JPEGs. PURE: it only looks at bytes the caller already read (the first
 * 256 KiB of each file), never touches storage and never throws on truncated or hostile input.
 *
 *   - `jpegMetadataMarkers`: an Exif segment, an XMP packet or an IPTC block anywhere in the window refuses the
 *     file (location and camera details must never be stored). It errs toward refusing; ffmpeg's output with
 *     `-map_metadata -1` has none of these.
 *   - `jpegSize`: width and height from the first SOF marker, found by walking the segments from the start.
 *     Every step is bounds-checked, so a cut-off or lying file gives null.
 *   - `PICTURE_RATIO` / `ratioInRange`: Instagram accepts pictures from 4:5 to 1.91:1.
 */
export const JPEG_SCAN_BYTES = 256 * 1024;

const latin1 = (s: string): Buffer => Buffer.from(s, "latin1");
const EXIF = latin1("Exif\0\0");
const XMP_MARKS = ["http://ns.adobe.com/xap/1.0/", "<?xpacket", "<x:xmpmeta"].map(latin1);
const IPTC_MARKS = [latin1("Photoshop 3.0\0"), latin1("8BIM")];

/** Metadata found at the start of a JPEG (empty = none). A file that is not a JPEG at all is reported too. */
export function jpegMetadataMarkers(head: Buffer): string[] {
  if (head.length < 3 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) return ["not a JPEG"];
  const found: string[] = [];
  if (head.includes(EXIF)) found.push("Exif segment");
  if (XMP_MARKS.some((m) => head.includes(m))) found.push("XMP packet");
  if (IPTC_MARKS.some((m) => head.includes(m))) found.push("IPTC block");
  return found;
}

/** Markers that start a frame and carry the size: C0..CF except DHT (C4), JPG (C8) and DAC (CC). */
const isSof = (m: number): boolean => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

/** The picture's size from its first SOF segment, or null when the buffer is not a JPEG, is cut off before the size, or is malformed. */
export function jpegSize(head: Buffer): { width: number; height: number } | null {
  if (head.length < 4 || head[0] !== 0xff || head[1] !== 0xd8) return null;
  let i = 2;
  while (i + 4 <= head.length) {
    if (head[i] !== 0xff) return null;
    // Any number of 0xFF fill bytes may precede a marker.
    while (i < head.length && head[i] === 0xff) i += 1;
    if (i >= head.length) return null;
    const marker = head[i];
    i += 1;
    // Markers with no length: stuffed zero, TEM, RSTn, SOI. Keep walking.
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    // Start of scan or end of image before any frame header: no size to find.
    if (marker === 0xd9 || marker === 0xda) return null;
    if (i + 2 > head.length) return null;
    const length = head.readUInt16BE(i);
    if (length < 2) return null;
    if (isSof(marker)) {
      // length(2) precision(1) height(2) width(2) ...
      if (length < 7 || i + 7 > head.length) return null;
      const height = head.readUInt16BE(i + 3);
      const width = head.readUInt16BE(i + 5);
      return width > 0 && height > 0 ? { width, height } : null;
    }
    i += length;
  }
  return null;
}

/** Instagram's range for a picture post, as width divided by height (4:5 up to 1.91:1). */
export const PICTURE_RATIO = { min: 0.8, max: 1.91 } as const;
const TOLERANCE = 0.01;

/** Whether a picture of this size is inside Instagram's range, with 1% of slack at each end for rounding. */
export function ratioInRange(size: { width: number; height: number }): boolean {
  if (!(size.width > 0) || !(size.height > 0)) return false;
  const ratio = size.width / size.height;
  return ratio >= PICTURE_RATIO.min * (1 - TOLERANCE) && ratio <= PICTURE_RATIO.max * (1 + TOLERANCE);
}
