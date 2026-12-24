import { describe, expect, it } from "vitest";
import { accentForeground, accentInUse, blend, brandInk, brandRing, brandTint, contrastRatio, isHexColor, parseHexInput, readAppColors, usableAccent } from "@/lib/brands/app-colors";
import { extractColors, parseColor } from "@/lib/brands/extract-colors";

describe("hex colours", () => {
  it("accepts only full #rrggbb", () => {
    expect(isHexColor("#2F6f4e")).toBe(true);
    for (const bad of ["#fff", "2f6f4e", "#2f6f4g", "#2f6f4e00", "red", "#2f6f4e;x", "", null, 1]) expect(isHexColor(bad), String(bad)).toBe(false);
  });

  it("reads what a person types", () => {
    expect(parseHexInput(" 2F6F4E ")).toBe("#2f6f4e");
    expect(parseHexInput("#abc")).toBe("#aabbcc");
    expect(parseHexInput("#ab")).toBeNull();
    expect(parseHexInput("green")).toBeNull();
  });
});

describe("usableAccent and accentForeground", () => {
  it("leaves a colour that already shows on white", () => {
    expect(usableAccent("#1A4FD6")).toBe("#1a4fd6");
  });

  it("darkens a pale colour to 3:1 and keeps its hue", () => {
    for (const pale of ["#ffd400", "#7ee0d0", "#ffffff", "#f7a1c4"]) {
      const out = usableAccent(pale);
      expect(contrastRatio(out, "#ffffff"), pale).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(out, "#ffffff"), pale).toBeLessThan(3.4);
    }
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(usableAccent("#ffd400").slice(i, i + 2), 16));
    expect(r!).toBeGreaterThan(g!);
    expect(g!).toBeGreaterThan(b!);
  });

  it("picks the text that reads better", () => {
    expect(accentForeground("#0a1f44")).toBe("#ffffff");
    expect(accentForeground("#ffd400")).toBe("#111111");
  });
});

describe("brand ink, tint and ring", () => {
  // Pale yellow, mid blue, near-black navy, bright red.
  const accents = ["#fff3a0", "#3b82f6", "#070b24", "#ff1a1a"];

  it("reads at 4.5:1 on the light page and on its tint", () => {
    for (const accent of accents) {
      const ink = brandInk(accent, "light");
      expect(contrastRatio(ink, "#ffffff"), accent).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(ink, blend(accent, "#ffffff", 0.12)), accent).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("reads at 4.5:1 on the dark page, its tint and an active tab", () => {
    for (const accent of accents) {
      const ink = brandInk(accent, "dark");
      for (const under of ["#0a0a0a", "#303030", blend(ink, "#0a0a0a", 0.14)]) expect(contrastRatio(ink, under), `${accent} on ${under}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("leaves a colour that already reads alone", () => {
    expect(brandInk("#070B24", "light")).toBe("#070b24");
    expect(brandInk("#fff3a0", "dark")).toBe("#fff3a0");
  });

  it("writes the tint as a see-through mix", () => {
    expect(brandTint("#3B82F6", "light")).toBe("color-mix(in oklab, #3b82f6 12%, transparent)");
    expect(brandTint("#070b24", "dark")).toBe(`color-mix(in oklab, ${brandInk("#070b24", "dark")} 14%, transparent)`);
  });

  it("lightens the ring only on the dark theme", () => {
    expect(brandRing("#070b24", "light")).toBe("#070b24");
    expect(contrastRatio(brandRing("#070b24", "dark"), "#0a0a0a")).toBeGreaterThanOrEqual(3);
  });
});

describe("readAppColors", () => {
  it("drops what is not well formed", () => {
    expect(readAppColors(null)).toBeNull();
    expect(readAppColors({ appColors: { status: "on" } })).toBeNull();
    expect(readAppColors({ appColors: { status: "kept", accent: "red", found: ["#112233", "x"] } })).toEqual({ status: "kept", found: ["#112233"] });
  });

  it("shows no accent when off", () => {
    expect(accentInUse(readAppColors({ appColors: { status: "off", accent: "#112233" } }))).toBeNull();
    expect(accentInUse({ status: "suggested", accent: "#112233" })).toBe("#112233");
    expect(accentInUse(undefined)).toBeNull();
  });
});

describe("parseColor", () => {
  it("reads rgb and hsl forms", () => {
    expect(parseColor("#ABC")).toBe("#aabbcc");
    expect(parseColor("rgb(255, 0, 128)")).toBe("#ff0080");
    expect(parseColor("rgba(100% 0% 0% / 90%)")).toBe("#ff0000");
    expect(parseColor("hsl(120, 100%, 25%)")).toBe("#008000");
    expect(parseColor("hsla(0.5turn 100% 50% / 1)")).toBe("#00ffff");
  });

  it("skips see-through and unreadable values", () => {
    expect(parseColor("rgba(0,0,0,0.1)")).toBeNull();
    expect(parseColor("rgb(var(--x))")).toBeNull();
    expect(parseColor("blue")).toBeNull();
  });
});

describe("extractColors", () => {
  it("puts the theme colour first, then named variables, then the most used", () => {
    const html = `<meta content="#c2185b" name="theme-color"><style>:root{--accent: #00796b; --brand-primary: #1a4fd6}</style>`;
    const css = [".a{color:#e65100}.b{background:#e65100}.c{border-color:#e65100}.d{color:#6a1b9a}.e{color:#6a1b9a}"];
    expect(extractColors(html, css)).toEqual(["#c2185b", "#1a4fd6", "#00796b", "#e65100", "#6a1b9a"]);
  });

  it("does not lead with a pale shade of a named colour", () => {
    const css = [":root{--brand-100:#d6d9fc;--brand-600:#533afd;--brand-800:#2e2b8c}a{color:#533afd}b{color:#533afd}"];
    expect(extractColors("", css)).toEqual(["#533afd", "#2e2b8c", "#d6d9fc"]);
  });

  it("orders by how often a colour is used, including style attributes", () => {
    const html = `<div style="color: rgb(106, 27, 154)"></div><div style='background: #6a1b9a'></div><p style="color:#e65100"></p>`;
    expect(extractColors(html, [])).toEqual(["#6a1b9a", "#e65100"]);
  });

  it("drops greys, near-white and near-black", () => {
    const css = ["a{color:#ffffff}b{color:#000}c{color:#888888}d{color:#fdf6f0}e{color:#0a0502}f{color:#1a4fd6}"];
    expect(extractColors(`<meta name="theme-color" content="#ffffff">`, css)).toEqual(["#1a4fd6"]);
  });

  it("merges near-duplicates and caps the list at five", () => {
    expect(extractColors("", ["a{color:#1a4fd6}b{color:#1b50d5}c{color:#1a4fd6}"])).toEqual(["#1a4fd6"]);
    const many = ["#c00000", "#00a000", "#0000c0", "#c000c0", "#00a0a0", "#c08000", "#6000c0"].map((c, i) => `.x${i}{color:${c}}`).join("");
    expect(extractColors("", [many])).toHaveLength(5);
  });

  it("reads bare HSL variables, and not ids, comments or WordPress presets", () => {
    expect(extractColors("", [":root{--primary: 0 100% 40%}"])).toEqual(["#cc0000"]);
    const css = ["#add:hover #bad{margin:0}/* color:#ff0000 */:root{--wp--preset--color--vivid-red:#cf2e2e}.has-vivid-red-color{color:#cf2e2e}"];
    expect(extractColors(`<a href="#bed">x</a>`, css)).toEqual([]);
  });

  it("copes with a page that is not well formed", () => {
    expect(extractColors("<style>a{color:#1a4fd6}", [])).toEqual(["#1a4fd6"]);
    expect(extractColors("<style".repeat(50_000) + "<meta".repeat(50_000), [])).toEqual([]);
  });
});
