/** The importer's fingerprint pass on real (temporary) files: MD5 equals the one-shot hash, the cache is used and invalidated. */
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cachePathFor, fingerprintAll, fingerprinter, Md5Cache, md5File } from "@/scripts/import-library/hash";
import { buildPlan, findDuplicates, needsFingerprint, type PlannedKind, type ScannedFile } from "../plan";
import { classifyFile } from "../paths";

let root: string;
const md5 = (b: string | Buffer) => createHash("md5").update(b).digest("hex");

const scanned = (rel: string, bytes: number): ScannedFile => {
  const c = classifyFile(rel.split("/").pop()!);
  if (!("type" in c)) throw new Error("media only");
  const top = rel.slice(0, rel.indexOf("/"));
  const m = /^(\d{4}-\d{2})\s+(.+)$/.exec(top)!;
  return { rel, bytes, type: c.type, kind: c.type.kind as PlannedKind, event: { name: m[2], folderMonth: m[1], canonicalFolder: top, fromAlias: false }, section: "events", captureSource: "unknown", containerSource: null, capturedAt: null };
};

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "fp-test-"));
  await mkdir(join(root, "2026-05 Event One"));
  await mkdir(join(root, "2026-06 Event Two"));
  await writeFile(join(root, "2026-05 Event One/a.jpg"), "same bytes");
  await writeFile(join(root, "2026-06 Event Two/other-name.jpg"), "same bytes");
  await writeFile(join(root, "2026-06 Event Two/c.jpg"), "different");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("importer fingerprints", () => {
  it("md5File equals the one-shot MD5", async () => {
    expect(await md5File(root, "2026-05 Event One/a.jpg")).toBe(md5("same bytes"));
  });

  it("plans: same contents under another path is skipped as already in the library; the others go in", async () => {
    const cache = await Md5Cache.load(join(root, ".cache/x-md5.json"));
    const fp = fingerprinter(root, cache);
    const files = [scanned("2026-05 Event One/a.jpg", 10), scanned("2026-06 Event Two/other-name.jpg", 10), scanned("2026-06 Event Two/c.jpg", 9)];
    const opts = { onlyPrefix: "2026-" };
    const imported = new Set(["2026-05 Event One/a.jpg"]); // a.jpg is in the library under its own path (and so has its fingerprint there)
    const need = needsFingerprint(files, opts, imported, new Map());
    expect(need.map((f) => f.rel)).toEqual(["2026-06 Event Two/other-name.jpg", "2026-06 Event Two/c.jpg"]);
    const byRel = await fingerprintAll(need.map((f) => f.rel), fp, cache);
    const plan = buildPlan(files, opts, imported, new Map(), undefined, { byRel, inLibrary: new Set([md5("same bytes")]), deleted: new Set() });
    expect(plan.skipped).toEqual([
      { rel: "2026-05 Event One/a.jpg", reason: "already_imported" },
      { rel: "2026-06 Event Two/other-name.jpg", reason: "in_library" },
    ]);
    expect(plan.items.map((f) => f.rel)).toEqual(["2026-06 Event Two/c.jpg"]);
  });

  it("finds same-event twins with the same single MD5 pass", async () => {
    await writeFile(join(root, "2026-05 Event One/copy.jpg"), "same bytes");
    const cache = await Md5Cache.load(join(root, ".cache/x-md5.json"));
    const dups = await findDuplicates([scanned("2026-05 Event One/a.jpg", 10), scanned("2026-05 Event One/copy.jpg", 10)], fingerprinter(root, cache));
    expect([...dups]).toEqual([["2026-05 Event One/copy.jpg", "2026-05 Event One/a.jpg"]]);
  });

  it("reuses the cache for an unchanged file and reads again when it changed", async () => {
    const file = join(root, ".cache/y-md5.json");
    const rel = "2026-06 Event Two/c.jpg";
    let cache = await Md5Cache.load(file);
    await fingerprinter(root, cache)(rel);
    await cache.save();
    expect([cache.hashed, cache.hits]).toEqual([1, 0]);

    cache = await Md5Cache.load(file); // a later run
    expect(await fingerprinter(root, cache)(rel)).toBe(md5("different"));
    expect([cache.hashed, cache.hits]).toEqual([0, 1]);

    await writeFile(join(root, rel), "changed!!");
    await utimes(join(root, rel), new Date(), new Date(Date.now() + 5000));
    expect(await fingerprinter(root, cache)(rel)).toBe(md5("changed!!"));
    expect(cache.hashed).toBe(1);
  });

  it("keeps the cache under .import-cache, named after the brand", () => {
    expect(cachePathFor("windandsea", "/repo")).toBe("/repo/.import-cache/windandsea-md5.json");
    expect(cachePathFor("a/b c", "/repo")).toBe("/repo/.import-cache/a_b_c-md5.json");
  });

  it("a file that cannot be read gets no fingerprint and does not stop the others", async () => {
    const cache = await Md5Cache.load(join(root, ".cache/z-md5.json"));
    const out = await fingerprintAll(["2026-06 Event Two/c.jpg", "2026-06 Event Two/missing.jpg"], fingerprinter(root, cache), cache);
    expect([...out.keys()]).toEqual(["2026-06 Event Two/c.jpg"]);
  });
});
