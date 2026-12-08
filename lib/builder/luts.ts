/**
 * The colour grades (3D LUTs, .cube) a cloud render may apply to a shot. A fixed list: the names match the files in
 * /Volumes/Seagate/shared/luts, which scripts/upload-luts.ts puts at `shared/luts/<name>.cube` in storage once. A shot
 * names one by `lut`; nothing else can reach the render as a grade.
 */
export const LUT_NAMES = [
  "dji-dlogm-to-rec709",
  "dji-mavic4pro-dlog-to-rec709",
  "nikon-nlog-to-rec709",
  "red-log3g10-rwg-to-rec709",
  "sony-slog3-sgamut3-to-rec709",
  /** A look, not a camera conversion: for already-graded Rec.709 footage (Windandsea cocoa: darker, warmer, deep blacks). */
  "windandsea-cocoa-warm",
  /** Nikon N-Log straight to the cocoa look (nikon-nlog-to-rec709 then windandsea-cocoa-warm), for ungraded Nikon originals. */
  "nikon-nlog-to-windandsea-cocoa-warm",
  /** The cocoa look for Danny's camera: its earlier grade left a yellow-green cast and grey blacks, corrected before the look. */
  "windandsea-cocoa-warm-danny",
] as const;
export type LutName = (typeof LUT_NAMES)[number];

export const isLutName = (name: unknown): name is LutName => typeof name === "string" && (LUT_NAMES as readonly string[]).includes(name);

/** Where a LUT lives in storage. */
export const lutKey = (name: LutName): string => `shared/luts/${name}.cube`;
