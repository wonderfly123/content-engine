/**
 * The folder walk on a real (temporary) folder laid out like the Windandsea one: top-level events, a camera-roll
 * container of event sub-folders with manifests, duplicates under other names, hidden files, a symlink to outside.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanFolder, enrich } from "../../../scripts/import-library/scan";
import { loadConfig, type LibraryConfig } from "../config";

let root: string;
let outside: string;
let cfg: LibraryConfig;

const put = (rel: string, body = "x") => {
  const p = join(root, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, body);
};

beforeAll(async () => {
  cfg = await loadConfig(resolve(__dirname, "../../../config/library-import/windandsea.json"));
  root = mkdtempSync(join(tmpdir(), "scan-test-"));
  outside = mkdtempSync(join(tmpdir(), "scan-outside-"));
  writeFileSync(join(outside, "secret.jpg"), "secret");
  put("2026-05 Bloomingdale's - Activation/photos/a.jpg");
  put("2026-05 Bloomingdale's - Activation/videos/b.mov");
  put("2026-05 Bloomingdale's - Activation/manifest.csv", "file,original_in_zip,captured\nphotos/a.jpg,x,2026-05-16 11:37:36\nvideos/b.mov,y,2026-05-31 07:52:13\n");
  put("2026-05 Bloomingdale's - Activation/notes.pdf");
  put("2026-02 iPhone Camera Roll/manifest-all.csv", "file\n");
  put("2026-02 iPhone Camera Roll/loose.jpg");
  put("2026-02 iPhone Camera Roll/2026-05 bloomingdales event (makeup date)/photos/c.jpg");
  put("2026-02 iPhone Camera Roll/2026-05 bloomingdales event (makeup date)/manifest.csv", "file,original_in_zip,captured\nphotos/c.jpg,z,\"2026-05-16 12:00:00\"\n");
  put("2026-02 iPhone Camera Roll/2026-05 runpod ai (aionthelot)/photos/d.jpg");
  put("2026-02 iPhone Camera Roll/2026-05 runpod ai (aionthelot)/manifest.csv", "file,original_in_zip,captured\nphotos/d.jpg,q,2025-02-04 14:48:55\n");
  put("2023-08 Windandsea Brand Assets/other/mark.svg");
  put("2023-08 Round 1 Edits/final.mov");
  put("2025-01 Old/z.jpg");
  put("2026-07 Hidden Stuff/.DS_Store");
  put("2026-07 Hidden Stuff/.trash/gone.jpg");
  symlinkSync(outside, join(root, "2026-08 Link"));
  symlinkSync(join(outside, "secret.jpg"), join(root, "2026-07 Hidden Stuff", "link.jpg"));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

describe("scanFolder", () => {
  it("resolves events by the deepest folder, merges aliases, and keeps container loose files out", async () => {
    const scan = await scanFolder(root, "", cfg);
    const byRel = new Map(scan.files.map((f) => [f.rel, f]));
    expect(byRel.get("2026-05 Bloomingdale's - Activation/photos/a.jpg")?.event).toMatchObject({ name: "Bloomingdale's - Activation", fromAlias: false });
    const twin = byRel.get("2026-02 iPhone Camera Roll/2026-05 bloomingdales event (makeup date)/photos/c.jpg")!;
    expect(twin.event).toMatchObject({ name: "Bloomingdale's - Activation", folderMonth: "2026-05", fromAlias: true });
    expect(twin.captureSource).toBe("iphone"); // the container's rule
    expect(byRel.get("2026-02 iPhone Camera Roll/2026-05 runpod ai (aionthelot)/photos/d.jpg")?.event?.name).toBe("runpod ai (aionthelot)");
    expect(byRel.has("2026-02 iPhone Camera Roll/loose.jpg")).toBe(false);
    expect(scan.ignored["files directly in a container folder"]).toBe(1);
  });

  it("reads capture times from each folder's manifest, relative to that folder", async () => {
    const scan = await scanFolder(root, "", cfg);
    const t = (rel: string) => scan.files.find((f) => f.rel === rel)?.capturedAt;
    expect(t("2026-05 Bloomingdale's - Activation/photos/a.jpg")).toBe("2026-05-16T11:37:36.000Z");
    expect(t("2026-05 Bloomingdale's - Activation/videos/b.mov")).toBe("2026-05-31T07:52:13.000Z");
    expect(t("2026-02 iPhone Camera Roll/2026-05 bloomingdales event (makeup date)/photos/c.jpg")).toBe("2026-05-16T12:00:00.000Z");
    expect(t("2026-02 iPhone Camera Roll/2026-05 runpod ai (aionthelot)/photos/d.jpg")).toBe("2025-02-04T14:48:55.000Z");
    expect(scan.manifestTimes).toBe(4);
  });

  it("gives sections and kinds from the folder rules", async () => {
    const scan = await scanFolder(root, "", cfg);
    const one = (rel: string) => scan.files.find((f) => f.rel === rel)!;
    expect(one("2023-08 Windandsea Brand Assets/other/mark.svg")).toMatchObject({ section: "brand_kit", kind: "logo" });
    expect(one("2023-08 Round 1 Edits/final.mov")).toMatchObject({ section: "finished_edits", kind: "video" });
    expect(one("2026-05 Bloomingdale's - Activation/photos/a.jpg")).toMatchObject({ section: "events", kind: "image" });
  });

  it("only walks the top-level folders with the prefix", async () => {
    const scan = await scanFolder(root, "2026-05", cfg);
    expect(scan.files.every((f) => f.rel.startsWith("2026-05 "))).toBe(true);
    expect(scan.files).toHaveLength(2);
  });

  it("ignores hidden files and folders, other file types, and never follows a symlink out of the folder", async () => {
    const scan = await scanFolder(root, "", cfg);
    expect(scan.files.some((f) => f.rel.includes("secret") || f.rel.includes("link.jpg") || f.rel.includes("gone.jpg") || f.rel.includes("2026-08 Link"))).toBe(false);
    expect(scan.ignored).toMatchObject({ "symbolic links": 2, "hidden folders": 1, ".DS_Store files": 1, ".pdf is not a photo or video": 1, ".csv is not a photo or video": 1 });
  });

  it("enrich: a camera make decides the source over the folder, and exif time fills only missing times", async () => {
    const scan = await scanFolder(root, "", cfg);
    const twin = "2026-02 iPhone Camera Roll/2026-05 bloomingdales event (makeup date)/photos/c.jpg";
    const a = "2026-05 Bloomingdale's - Activation/photos/a.jpg";
    const out = enrich(scan.files, new Map([[twin, { make: "SONY", capturedAt: "2030-01-01T00:00:00.000Z" }], [a, { make: "Apple", capturedAt: "2030-01-01T00:00:00.000Z" }]]), cfg);
    const get = (rel: string) => out.find((f) => f.rel === rel)!;
    expect(get(twin)).toMatchObject({ captureSource: "pro_camera", capturedAt: "2026-05-16T12:00:00.000Z" }); // manifest time wins
    expect(get(a)).toMatchObject({ captureSource: "iphone" });
    const z = out.find((f) => f.rel.endsWith("z.jpg"))!;
    expect(z.captureSource).toBe("unknown"); // folders mix phones and cameras: honest default
  });
});
