/**
 * A brand's own accent colours in the app (brands.settings_json `appColors`). The app stays black and
 * white; the accent replaces `primary` (buttons, focus ring) and lightly colours what is selected
 * (the `brand-tint` and `brand-ink` variables in app/globals.css). Pure and safe to
 * import from the browser. Reading a website is in ./extract-colors and ./site-colors; saving is in
 * ./app-colors-store.
 */

/** At most this many colours found on a website are kept and offered as swatches. */
export const MAX_FOUND_COLORS = 5;

export interface AppColors {
  /** The accent in use, "#rrggbb". Absent with status "off". */
  accent?: string;
  /** Colors found on the website, best first (at most 5), offered as swatches. */
  found?: string[];
  /** "suggested": found by onboarding, switched on, the person has not answered yet. "kept": they confirmed or picked one. "off": Nekter's regular colors. */
  status: "suggested" | "kept" | "off";
}

const HEX = /^#[0-9a-f]{6}$/i;

/** Whether a value is a full "#rrggbb" colour. */
export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && HEX.test(value);
}

/** What a person typed as "#rrggbb" (with or without "#", three or six digits), or null. */
export function parseHexInput(value: string): string | null {
  const v = value.trim().replace(/^#/, "").toLowerCase();
  if (/^[0-9a-f]{3}$/.test(v)) return `#${[...v].map((c) => c + c).join("")}`;
  return /^[0-9a-f]{6}$/.test(v) ? `#${v}` : null;
}

/** The stored setting, with anything that is not well formed left out; null when there is none. */
export function readAppColors(settings: { appColors?: unknown } | null | undefined): AppColors | null {
  const raw = settings?.appColors as Partial<AppColors> | null | undefined;
  if (!raw || (raw.status !== "suggested" && raw.status !== "kept" && raw.status !== "off")) return null;
  const found = Array.isArray(raw.found) ? raw.found.filter(isHexColor).slice(0, MAX_FOUND_COLORS) : [];
  return {
    status: raw.status,
    ...(raw.status !== "off" && isHexColor(raw.accent) ? { accent: raw.accent } : {}),
    ...(found.length ? { found } : {}),
  };
}

/** The accent the app should show for a setting: null for Nekter's regular colours. */
export function accentInUse(colors: AppColors | null | undefined): string | null {
  return colors && colors.status !== "off" && isHexColor(colors.accent) ? colors.accent : null;
}

export type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}

export function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;
}

/** Hue in degrees, saturation and lightness 0 to 1. */
export function rgbToHsl([r, g, b]: Rgb): [number, number, number] {
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === rn ? ((gn - bn) / d + 6) % 6 : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return [h * 60, s, l];
}

export function hslToRgb(h: number, s: number, l: number): Rgb {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + (((h % 360) + 360) % 360) / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two "#rrggbb" colours, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

const MIN_ON_WHITE = 3;

/** The colour to use as an accent on a white page: darkened (same hue) until it reaches 3:1 against white. */
export function usableAccent(hex: string): string {
  const color = hex.toLowerCase();
  if (contrastRatio(color, "#ffffff") >= MIN_ON_WHITE) return color;
  const [h, s, l] = rgbToHsl(hexToRgb(color));
  for (let next = l - 0.01; next > 0; next -= 0.01) {
    const darker = rgbToHex(hslToRgb(h, s, next));
    if (contrastRatio(darker, "#ffffff") >= MIN_ON_WHITE) return darker;
  }
  return "#111111";
}

/** White or near-black text, whichever reads better on the accent. */
export function accentForeground(hex: string): "#ffffff" | "#111111" {
  return contrastRatio(hex, "#ffffff") >= contrastRatio(hex, "#111111") ? "#ffffff" : "#111111";
}

/** How much of the colour a selected item's soft background holds, per theme. */
const TINT_ALPHA = { light: 0.12, dark: 0.14 } as const;
/** The page background of each theme (--background in app/globals.css). */
const PAGE = { light: "#ffffff", dark: "#0a0a0a" } as const;
/** The lightest dark surface accent text sits on (an active tab), lighter than the page itself. */
const DARK_SURFACE = "#303030";

export type Theme = keyof typeof TINT_ALPHA;

/** `color` laid over `under` at `alpha`, as the browser draws a see-through background. */
export function blend(color: string, under: string, alpha: number): string {
  const base = hexToRgb(under);
  return rgbToHex(hexToRgb(color).map((v, i) => v * alpha + base[i]! * (1 - alpha)) as Rgb);
}

/** The nearest shade of `hex` (same hue) that passes, stepping its lightness down or up. */
function shadeUntil(hex: string, step: number, passes: (color: string) => boolean): string {
  const color = hex.toLowerCase();
  if (passes(color)) return color;
  const [h, s, l] = rgbToHsl(hexToRgb(color));
  for (let next = l + step; next > 0 && next < 1; next += step) {
    const shade = rgbToHex(hslToRgb(h, s, next));
    if (passes(shade)) return shade;
  }
  return step < 0 ? "#111111" : "#ffffff";
}

/**
 * Accent-coloured text and icons for a theme: the accent, darkened (light theme) or lightened (dark
 * theme) until it reads at 4.5:1 on the page and on its own tint.
 */
export function brandInk(hex: string, theme: Theme): string {
  const alpha = TINT_ALPHA[theme];
  if (theme === "light") {
    const tint = blend(hex, PAGE.light, alpha);
    return shadeUntil(hex, -0.01, (c) => contrastRatio(c, PAGE.light) >= 4.5 && contrastRatio(c, tint) >= 4.5);
  }
  return shadeUntil(hex, 0.01, (c) => contrastRatio(c, DARK_SURFACE) >= 4.5 && contrastRatio(c, blend(c, PAGE.dark, alpha)) >= 4.5);
}

/** The soft background of a selected item. On the dark theme it is mixed from the lightened shade, so a deep accent still shows. */
export function brandTint(hex: string, theme: Theme): string {
  const color = theme === "light" ? hex.toLowerCase() : brandInk(hex, "dark");
  return `color-mix(in oklab, ${color} ${Math.round(TINT_ALPHA[theme] * 100)}%, transparent)`;
}

/** The focus ring of a theme: the accent itself on light, lightened on dark until it shows (3:1). */
export function brandRing(hex: string, theme: Theme): string {
  return theme === "light" ? hex.toLowerCase() : shadeUntil(hex, 0.01, (c) => contrastRatio(c, PAGE.dark) >= 3);
}
