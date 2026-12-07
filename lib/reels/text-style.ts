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

/**
 * The palette for a brand (by slug). Every brand has the house colours for now. `defaultColor` is the brand's own
 * default text colour (brands.settings_json `textColor`, see `brandTextColor`): the colour used when nothing was chosen.
 * A name that is not in the palette is ignored, so a brand without one keeps the house fallback (yellow).
 */
export function textPalette(_brand?: string | null, defaultColor?: string | null): TextPalette {
  return isTextColor(defaultColor) && defaultColor !== HOUSE_PALETTE.fallback ? { ...HOUSE_PALETTE, fallback: defaultColor } : HOUSE_PALETTE;
}

export const DEFAULT_TEXT_COLOR = HOUSE_PALETTE.fallback;

/** The brand's default text colour from its settings JSON: a palette name, or undefined (use the house yellow). */
export function brandTextColor(settings: { textColor?: unknown } | null | undefined): string | undefined {
  const c = settings?.textColor;
  return isTextColor(c) ? c : undefined;
}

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

/**
 * The text box's width: the widest a line may be, as a percentage of the frame WIDTH. Narrower puts fewer words on each
 * line. 88 is what the overlay and the render have always used; the render worker accepts 30 to 95.
 */
export const TEXT_WIDTH_MIN = 30;
export const TEXT_WIDTH_MAX = 95;
export const DEFAULT_TEXT_WIDTH = 88;

/** A width snapped to 0.5 and kept from 30 to 95; `fallback` for anything that is not a finite number. */
export function clampTextWidth(width: unknown, fallback: number = DEFAULT_TEXT_WIDTH): number {
  const n = typeof width === "number" && Number.isFinite(width) ? width : fallback;
  return Math.min(TEXT_WIDTH_MAX, Math.max(TEXT_WIDTH_MIN, Math.round(n * 2) / 2));
}

/** The opening text's look. */
export interface HookStyle {
  /** Percent of the frame width. */
  size: number;
  /** A palette colour name. */
  color: string;
  /** The box's width (the longest line), percent of the frame width. */
  width: number;
}

export const DEFAULT_HOOK_STYLE: HookStyle = { size: DEFAULT_HOOK_SIZE, color: DEFAULT_TEXT_COLOR, width: DEFAULT_TEXT_WIDTH };

/** The style stored on a cut, with the defaults for whatever was never set (or is no longer valid). */
export const hookStyleOf = (cut: { hookSize?: number; hookColor?: string; hookWidth?: number }, palette: TextPalette = HOUSE_PALETTE): HookStyle => ({
  size: clampTextSize(cut.hookSize, DEFAULT_HOOK_SIZE),
  color: colorName(cut.hookColor, palette),
  width: clampTextWidth(cut.hookWidth),
});

/**
 * A style from untrusted input: a finite size (clamped) and a palette name, otherwise null. The width is optional (a
 * page from before it existed does not send it): `fallbackWidth`, the stored one, when it is missing; clamped when sent,
 * and null when it is sent but not a finite number.
 */
export function parseHookStyle(input: unknown, fallbackWidth: number = DEFAULT_TEXT_WIDTH): HookStyle | null {
  if (typeof input !== "object" || input === null) return null;
  const { size, color, width } = input as Record<string, unknown>;
  if (typeof size !== "number" || !Number.isFinite(size) || !isTextColor(color)) return null;
  if (width !== undefined && (typeof width !== "number" || !Number.isFinite(width))) return null;
  return { size: clampTextSize(size, DEFAULT_HOOK_SIZE), color, width: clampTextWidth(width, fallbackWidth) };
}

export const sameHookStyle = (a: HookStyle, b: HookStyle): boolean => a.size === b.size && a.color === b.color && a.width === b.width;
export const isDefaultHookStyle = (s: HookStyle): boolean => sameHookStyle(s, DEFAULT_HOOK_STYLE);
