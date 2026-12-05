/**
 * How on-screen words look on a cloud-rendered cut: the colours a reviewer may pick (by NAME, never a hex from the
 * browser) and the size range. One module for the overlay in the browser, the server that stores the choice and builds
 * the render job (which turns the name into its hex here), and so, through the job, the render worker.
 *
 * Every brand uses the house palette today. A per-brand palette goes in `textPalette`: callers always ask it for the
 * palette of the cut's brand and never list colours themselves, so adding one changes nothing else.
 */

export interface TextColorOption {
  /** What is stored and sent: a short lowercase name. */
  name: string;
  /** What a person sees next to the swatch. */
  label: string;
  /** #RRGGBB, upper case. */
  hex: string;
}

export interface TextPalette {
  colors: readonly TextColorOption[];
  /** The colour when nothing was chosen, or a stored name is no longer in the palette. */
  fallback: string;
}

/** The house look: the trial reel yellow, plus white and near-black. */
export const HOUSE_PALETTE: TextPalette = {
  colors: [
    { name: "yellow", label: "Yellow", hex: "#E3A838" },
    { name: "white", label: "White", hex: "#FFFFFF" },
    { name: "black", label: "Black", hex: "#111111" },
  ],
  fallback: "yellow",
};

/** The palette for a brand (by slug). Every brand has the house palette for now. */
export function textPalette(_brand?: string | null): TextPalette {
  return HOUSE_PALETTE;
}

export const DEFAULT_TEXT_COLOR = HOUSE_PALETTE.fallback;

/** Whether `name` is a colour of the palette. */
export const isTextColor = (name: unknown, palette: TextPalette = HOUSE_PALETTE): name is string =>
  typeof name === "string" && palette.colors.some((c) => c.name === name);

/** The hex of a colour name; the palette's fallback for anything else. */
export function colorHex(name: string | undefined | null, palette: TextPalette = HOUSE_PALETTE): string {
  return (palette.colors.find((c) => c.name === name) ?? palette.colors.find((c) => c.name === palette.fallback) ?? palette.colors[0]).hex;
}

/** A stored colour name, or the fallback when it is missing or not in the palette. */
export const colorName = (name: string | undefined | null, palette: TextPalette = HOUSE_PALETTE): string => (isTextColor(name, palette) ? name : palette.fallback);

/** Font size as a percentage of the frame WIDTH (the render worker accepts 3 to 14). */
export const TEXT_SIZE_MIN = 3;
export const TEXT_SIZE_MAX = 14;
export const TEXT_SIZE_STEP = 0.5;
/** The opening text today: 7% of the width (76 px on a 1080 px frame), as the overlay and the render have always drawn it. */
export const DEFAULT_HOOK_SIZE = 7;

/** A size snapped to 0.1 and kept from 3 to 14; `fallback` for anything that is not a finite number. */
export function clampTextSize(size: unknown, fallback: number): number {
  const n = typeof size === "number" && Number.isFinite(size) ? size : fallback;
  return Math.min(TEXT_SIZE_MAX, Math.max(TEXT_SIZE_MIN, Math.round(n * 10) / 10));
}

/** The opening text's look. */
export interface HookStyle {
  /** Percent of the frame width. */
  size: number;
  /** A palette colour name. */
  color: string;
}

export const DEFAULT_HOOK_STYLE: HookStyle = { size: DEFAULT_HOOK_SIZE, color: DEFAULT_TEXT_COLOR };

/** The style stored on a cut, with the defaults for whatever was never set (or is no longer valid). */
export const hookStyleOf = (cut: { hookSize?: number; hookColor?: string }): HookStyle => ({
  size: clampTextSize(cut.hookSize, DEFAULT_HOOK_SIZE),
  color: colorName(cut.hookColor),
});

/** A style from untrusted input: a finite size (clamped) and a palette name, otherwise null. */
export function parseHookStyle(input: unknown): HookStyle | null {
  if (typeof input !== "object" || input === null) return null;
  const { size, color } = input as Record<string, unknown>;
  if (typeof size !== "number" || !Number.isFinite(size) || !isTextColor(color)) return null;
  return { size: clampTextSize(size, DEFAULT_HOOK_SIZE), color };
}

export const sameHookStyle = (a: HookStyle, b: HookStyle): boolean => a.size === b.size && a.color === b.color;
export const isDefaultHookStyle = (s: HookStyle): boolean => sameHookStyle(s, DEFAULT_HOOK_STYLE);
