import { resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadConfig, type LibraryConfig } from "../config";
import { captureSourceFor, hasWord, kindFor, resolveFolders, sectionFor } from "../folders";

let cfg: LibraryConfig;
beforeAll(async () => {
  cfg = await loadConfig(resolve(__dirname, "../../../config/library-import/windandsea.json"));
});

const at = (...segments: string[]) => resolveFolders(cfg, segments);

describe("the deepest event folder is the event", () => {
  it("is the top-level folder when it has no event folders inside", () => {
    expect(at("2026-05 Bloomingdale's - Activation", "photos")).toMatchObject({ eventDir: "2026-05 Bloomingdale's - Activation", name: "Bloomingdale's - Activation", folderMonth: "2026-05", fromAlias: false });
  });

  it("is the sub-folder of a container, never the container", () => {
    const r = at("2026-02 iPhone Camera Roll", "2026-02 Walkabout", "photos")!;
    expect(r.eventDir).toBe("2026-02 iPhone Camera Roll/2026-02 Walkabout");
    expect(r.name).toBe("Walkabout");
    expect(r.containerSource).toBe("iphone");
  });

  it("has no event when no folder on the path is event-named", () => {
    expect(at("_LUT")).toBeNull();
    expect(at()).toBeNull();
  });

  it("keeps a sub-folder's month prefix as a fallback only", () => {
    expect(at("2026-02 iPhone Camera Roll", "2026-05 runpod ai (aionthelot)", "photos")).toMatchObject({ name: "runpod ai (aionthelot)", folderMonth: "2026-05" });
  });
});

describe("aliases merge duplicate folders into the top-level folder's name", () => {
  it.each([
    ["2026-02 Yet. Lululemon Event", "lululemon x Verve - YET", "2026-02"],
    ["2026-02 UTC Tarte Event", "Tarte - Trippin with Tarte", "2026-02"],
    ["2026-05 bloomingdales event (makeup date)", "Bloomingdale's - Activation", "2026-05"],
  ])("%s", (folder, name, month) => {
    const camera = at("2026-02 iPhone Camera Roll", folder, "photos")!;
    expect(camera).toMatchObject({ name, folderMonth: month, fromAlias: true });
    // The top-level folder and its camera-roll twin resolve to the same event.
    const top = at(`${month} ${name}`, "photos")!;
    expect(top.name).toBe(camera.name);
    expect(top.fromAlias).toBe(false);
    // Case and spacing of the alias do not matter.
    expect(at("2026-02 iPhone Camera Roll", folder.toUpperCase().replace(/ /g, "  "), "photos")?.name).toBe(name);
  });
});

describe("sections", () => {
  it("defaults to events and follows folder-name keywords as whole words", () => {
    expect(sectionFor(cfg, ["2026-05 Bloomingdale's - Activation", "photos"])).toBe("events");
    expect(sectionFor(cfg, ["2023-08 Round 1 Edits"])).toBe("finished_edits");
    expect(sectionFor(cfg, ["2023-07 Windandsea Brand Assets", "photos"])).toBe("brand_kit");
    expect(sectionFor(cfg, ["2023-08 Windandsea Business Cards"])).toBe("brand_kit");
    expect(sectionFor(cfg, ["2024-05 Corporate Deck"])).toBe("brand_kit");
    expect(sectionFor(cfg, ["2024-05 Decker Gala"])).toBe("events"); // "deck" is not a whole word there
    expect(sectionFor(cfg, ["2025-02 Salute Party"])).toBe("events"); // nor "lut"
  });

  it("is reported by resolveFolders", () => {
    expect(at("2023-08 Round 1 Edits", "videos")?.section).toBe("finished_edits");
  });

  it("matches whole words only", () => {
    expect(hasWord("Round 1 Edits", "edits")).toBe(true);
    expect(hasWord("Credits", "edits")).toBe(false);
  });
});

describe("capture source", () => {
  it("trusts a known camera make over the folder", () => {
    expect(captureSourceFor(cfg, "Apple", null)).toBe("iphone");
    expect(captureSourceFor(cfg, "Canon", "iphone")).toBe("pro_camera");
    expect(captureSourceFor(cfg, "SONY", null)).toBe("pro_camera");
    expect(captureSourceFor(cfg, "NIKON CORPORATION", null)).toBe("pro_camera");
  });

  it("knows camera makers beyond the config's list (DJI, GoPro, Insta360) without a config entry", () => {
    expect(captureSourceFor(cfg, "DJI", null)).toBe("pro_camera");
    expect(captureSourceFor(cfg, "GoPro", "iphone")).toBe("pro_camera");
    expect(captureSourceFor(cfg, "Apple Inc.", null)).toBe("iphone");
  });

  it("falls back to the container rule, then to unknown (folders mix phones and cameras)", () => {
    expect(captureSourceFor(cfg, null, "iphone")).toBe("iphone");
    expect(captureSourceFor(cfg, "Mystery Co", "iphone")).toBe("iphone");
    expect(captureSourceFor(cfg, null, null)).toBe("unknown");
    expect(captureSourceFor(cfg, undefined, null)).toBe("unknown");
  });
});

describe("kinds from folder rules", () => {
  it("makes logos and graphics of stills in the rule's folders, never of videos", () => {
    expect(kindFor(cfg, ["2023-07 Windandsea Brand Assets", "other"], "mark.svg", "image")).toBe("logo");
    expect(kindFor(cfg, ["2023-07 Windandsea Brand Assets", "photos"], "shoot.jpg", "image")).toBe("image");
    expect(kindFor(cfg, ["2023-09 Logos"], "white.png", "image")).toBe("logo");
    expect(kindFor(cfg, ["2024-05 Something"], "windandsea_logo_black.png", "image")).toBe("logo");
    expect(kindFor(cfg, ["2023-08 Windandsea Business Cards"], "front.png", "image")).toBe("graphic");
    expect(kindFor(cfg, ["2024-05 Corporate Deck"], "slide1.jpg", "image")).toBe("graphic");
    expect(kindFor(cfg, ["2024-05 Corporate Deck"], "walk.mov", "video")).toBe("video");
    expect(kindFor(cfg, ["2026-05 Bloomingdale's - Activation", "photos"], "a.jpg", "image")).toBe("image");
  });
});
