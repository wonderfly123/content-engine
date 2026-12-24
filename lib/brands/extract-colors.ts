/**
 * The brand colours written in a website's HTML and stylesheets. Pure text matching (no browser):
 * the theme colour first, then CSS variables named like brand colours, then the most used colours.
 */
import { hexToRgb, hslToRgb, MAX_FOUND_COLORS, rgbToHex, rgbToHsl, type Rgb } from "./app-colors";

/** WordPress ships these in every site's CSS; they say nothing about the brand, so they are not counted. */
const PLATFORM_PALETTE = new Set(["#cf2e2e", "#ff6900", "#fcb900", "#7bdcb5", "#00d084", "#8ed1fc", "#0693e3", "#9b51e0", "#f78da7", "#abb8c3"]);

/** Variable names that suggest a brand colour, strongest first. */
const NAMES = ["primary", "brand", "accent", "main"];

/** A CSS colour token: #rgb, #rrggbb, rgb()/rgba(), hsl()/hsla(). */
const TOKEN = /#(?:[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z_-])|\b(?:rgb|hsl)a?\(\s*[^()]{1,60}\)/gi;

function channel(part: string, scale: number): number | null {
  const n = Number.parseFloat(part);
  if (!Number.isFinite(n)) return null;
  return part.endsWith("%") ? (n / 100) * scale : n;
}

/** One colour token as "#rrggbb"; null when it cannot be read or is mostly see-through (shadows, overlays). */
export function parseColor(token: string): string | null {
  const t = token.trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(t)) return t;
  if (/^#[0-9a-f]{3}$/.test(t)) return `#${[...t.slice(1)].map((c) => c + c).join("")}`;
  const fn = /^(rgb|hsl)a?\(([^()]*)\)$/.exec(t);
  if (!fn) return null;
  const parts = fn[2]!.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  if (parts[3] !== undefined && (channel(parts[3], 1) ?? 0) < 0.5) return null;
  if (fn[1] === "rgb") {
    const rgb = parts.slice(0, 3).map((p) => channel(p, 255));
    return rgb.some((v) => v === null) ? null : rgbToHex(rgb as Rgb);
  }
  const hue = Number.parseFloat(parts[0]!) * (parts[0]!.endsWith("turn") ? 360 : 1);
  const s = channel(parts[1]!, 1);
  const l = channel(parts[2]!, 1);
  if (!Number.isFinite(hue) || s === null || l === null || s > 1 || l > 1) return null;
  return rgbToHex(hslToRgb(hue, s, l));
}

/** Near-white, near-black and greys are page furniture, not a brand colour. */
export function isBrandColor(hex: string): boolean {
  const rgb = hexToRgb(hex);
  const [, s, l] = rgbToHsl(rgb);
  const chroma = (Math.max(...rgb) - Math.min(...rgb)) / 255;
  return l <= 0.92 && l >= 0.08 && s >= 0.2 && chroma >= 0.12;
}

const near = (a: string, b: string) => {
  const [x, y] = [hexToRgb(a), hexToRgb(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 40;
};

/** The contents of every <style> block (scanned by position, so unclosed tags cost nothing extra). */
function styleBlocks(html: string): string[] {
  const lower = html.toLowerCase();
  const out: string[] = [];
  let at = 0;
  for (;;) {
    const open = lower.indexOf("<style", at);
    if (open < 0) return out;
    const start = lower.indexOf(">", open);
    if (start < 0) return out;
    const end = lower.indexOf("</style", start);
    out.push(html.slice(start + 1, end < 0 ? html.length : end));
    if (end < 0) return out;
    at = end + 7;
  }
}

/** One attribute of a single tag. */
export function attribute(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
}

function themeColors(html: string): string[] {
  const out: string[] = [];
  for (const [tag] of html.matchAll(/<meta\b[^<>]*>/gi)) {
    if (attribute(tag, "name")?.toLowerCase() !== "theme-color") continue;
    const color = parseColor(attribute(tag, "content") ?? "");
    if (color) out.push(color);
  }
  return out;
}

/** `property: value` pairs; selectors are not values, so an id like `#add` is never read as a colour. */
function declarations(css: string): Array<[string, string]> {
  const clean = css.replace(/\/\*[\s\S]*?(\*\/|$)/g, " ");
  return [...clean.matchAll(/(?:^|[;{}])\s*([-\w]+)\s*:\s*([^;{}]+)(?=[;}]|$)/g)].map((m) => [m[1]!.toLowerCase(), m[2]!]);
}

/** The colour a variable holds, including a bare "221 83% 53%" triplet (shadcn style). */
function variableColor(value: string): string | null {
  const token = value.match(TOKEN)?.[0];
  if (token) return parseColor(token);
  const bare = /^\s*(-?[\d.]+)(?:deg)?[\s,]+([\d.]+%)[\s,]+([\d.]+%)\s*(?:!important)?\s*$/.exec(value);
  return bare ? parseColor(`hsl(${bare[1]} ${bare[2]} ${bare[3]})`) : null;
}

/** Up to five candidate brand colours from a page and its stylesheets, best first. */
export function extractColors(html: string, css: string[]): string[] {
  const inline = [...html.matchAll(/\sstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => m[1] ?? m[2] ?? "");
  const all = [...styleBlocks(html), ...inline, ...css].flatMap(declarations);

  const named: Array<{ rank: number; color: string }> = [];
  const counts = new Map<string, number>();
  for (const [property, value] of all) {
    // A platform's preset variables are its own palette, unless the name itself says brand colour.
    const rank = property.startsWith("--") ? NAMES.findIndex((n) => property.includes(n)) : -1;
    if (rank >= 0) {
      const color = variableColor(value);
      if (color) named.push({ rank, color });
    }
    if (property.startsWith("--wp--preset--")) continue;
    for (const [token] of value.matchAll(TOKEN)) {
      const color = parseColor(token);
      if (color && !PLATFORM_PALETTE.has(color) && isBrandColor(color)) counts.set(color, (counts.get(color) ?? 0) + 1);
    }
  }

  // Shades a hair apart count as one colour, under its most used shade.
  const groups: Array<{ color: string; count: number }> = [];
  for (const [color, count] of [...counts].sort((a, b) => b[1] - a[1])) {
    const group = groups.find((g) => near(g.color, color));
    if (group) group.count += count;
    else groups.push({ color, count });
  }

  // Design systems name every shade ("--brand-100"): pale tints go last, then by name, then by how much each is used.
  const tint = (color: string) => (rgbToHsl(hexToRgb(color))[2] > 0.75 ? 1 : 0);
  const used = (color: string) => groups.find((g) => near(g.color, color))?.count ?? 0;
  named.sort((a, b) => tint(a.color) - tint(b.color) || a.rank - b.rank || used(b.color) - used(a.color));

  const ordered = [
    ...themeColors(html),
    ...named.map((n) => n.color),
    ...groups.sort((a, b) => b.count - a.count).map((g) => g.color),
  ];
  const out: string[] = [];
  for (const color of ordered) {
    if (out.length === MAX_FOUND_COLORS) break;
    if (isBrandColor(color) && !out.some((c) => near(c, color))) out.push(color);
  }
  return out;
}
