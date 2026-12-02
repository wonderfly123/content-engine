import { describe, expect, it } from "vitest";
import { classifyFile, deterministicAssetId, isHidden, parseEventFolder, relativeInside, resolveInside } from "../paths";

describe("parseEventFolder", () => {
  it("splits the month and the event name", () => {
    expect(parseEventFolder("2026-05 Bloomingdale's - Activation")).toEqual({ month: "2026-05", name: "Bloomingdale's - Activation" });
    expect(parseEventFolder("2026-02 lululemon x Verve - YET")).toEqual({ month: "2026-02", name: "lululemon x Verve - YET" });
    expect(parseEventFolder("2026-06   Malibu  x  Mavericks Beach Club ")).toEqual({ month: "2026-06", name: "Malibu x Mavericks Beach Club" });
    expect(parseEventFolder("2026-10_Malibu - Music Track")?.month).toBe("2026-10");
  });

  it("is not fooled by other folders", () => {
    for (const bad of ["_LUT", ".trash", "Windandsea Brand Assets", "2026 Deepgram", "2026-13 Nope", "2026-00 Nope", "2026-05", "2026-05 ", "26-05 Short"]) expect(parseEventFolder(bad)).toBeNull();
  });
});

describe("classifyFile", () => {
  it("takes photos and videos, any case", () => {
    expect(classifyFile("IMG_1.JPG")).toMatchObject({ type: { kind: "image", mime: "image/jpeg", needsConversion: false } });
    expect(classifyFile("a.png")).toMatchObject({ type: { kind: "image", mime: "image/png" } });
    expect(classifyFile("a.HEIC")).toMatchObject({ type: { kind: "image", needsConversion: true } });
    expect(classifyFile("clip.MOV")).toMatchObject({ type: { kind: "video", mime: "video/quicktime", ext: "mov" } });
    expect(classifyFile("clip.mp4")).toMatchObject({ type: { kind: "video", mime: "video/mp4" } });
  });

  it("skips documents, audio, archives, hidden and extension-less files", () => {
    for (const name of ["shots.csv", "song.mp3", "deck.pdf", "all.zip", ".DS_Store", ".hidden.jpg", "README", "photo.jpg.txt"]) expect(classifyFile(name)).toHaveProperty("skip");
  });
});

describe("paths stay inside the import folder", () => {
  it("resolves a normal relative path", () => {
    expect(resolveInside("/data/WSC", "2026-05 X/a.jpg")).toBe("/data/WSC/2026-05 X/a.jpg");
  });

  it("refuses to leave the folder", () => {
    for (const bad of ["../secret.jpg", "a/../../secret.jpg", "/etc/passwd", "", ".", "a\0b.jpg"]) expect(() => resolveInside("/data/WSC", bad)).toThrow();
    // A sibling folder that merely shares the prefix is outside too.
    expect(() => resolveInside("/data/WSC", "../WSC-other/a.jpg")).toThrow();
  });

  it("records paths relative to the folder with forward slashes", () => {
    expect(relativeInside("/data/WSC", "/data/WSC/2026-05 X/a.jpg")).toBe("2026-05 X/a.jpg");
    expect(() => relativeInside("/data/WSC", "/data/WSC2/a.jpg")).toThrow();
    expect(() => relativeInside("/data/WSC", "/data/WSC")).toThrow();
  });

  it("knows hidden names", () => {
    expect(isHidden(".DS_Store")).toBe(true);
    expect(isHidden("2026-05 X")).toBe(false);
  });
});

describe("deterministicAssetId", () => {
  const brand = "11111111-1111-4111-8111-111111111111";
  it("is the same for the same brand and path, different otherwise, and a uuid", () => {
    const a = deterministicAssetId(brand, "2026-05 X/a.jpg");
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(deterministicAssetId(brand, "2026-05 X/a.jpg")).toBe(a);
    expect(deterministicAssetId(brand, "2026-05 X/b.jpg")).not.toBe(a);
    expect(deterministicAssetId("22222222-2222-4222-8222-222222222222", "2026-05 X/a.jpg")).not.toBe(a);
  });

  it("treats composed and decomposed accents as one path", () => {
    expect(deterministicAssetId(brand, "2026-05 Café/a.jpg")).toBe(deterministicAssetId(brand, "2026-05 Café/a.jpg"));
  });
});
