import { describe, expect, it } from "vitest";
import { classifyFile } from "../paths";
import { broughtBack, buildPlan, countSkips, deletedInfo, findDuplicates, needsFingerprint, topFolder, type Fingerprints, type PlannedKind, type ScannedFile } from "../plan";

const file = (rel: string, over: Partial<ScannedFile> & { bytes?: number } = {}): ScannedFile => {
  const c = classifyFile(rel.split("/").pop()!);
  if (!("type" in c)) throw new Error("test file must be media");
  const top = rel.includes("/") ? rel.slice(0, rel.indexOf("/")) : null;
  const m = top ? /^(\d{4}-\d{2})\s+(.+)$/.exec(top) : null;
  return {
    rel,
    bytes: over.bytes ?? 1000,
    type: c.type,
    kind: (c.type.kind as PlannedKind),
    event: m ? { name: m[2], folderMonth: m[1], canonicalFolder: top!, fromAlias: false } : null,
    section: "events",
    captureSource: "unknown",
    containerSource: null,
    capturedAt: null,
    ...over,
  };
};

const files = [
  file("2026-05 Bloomingdale's - Activation/b.mov", { bytes: 5_000, capturedAt: "2026-05-16T11:00:00.000Z" }),
  file("2026-05 Bloomingdale's - Activation/a.jpg", { bytes: 1_000, capturedAt: "2026-05-16T11:37:36.000Z", captureSource: "pro_camera" }),
  file("2026-06 Aloha - Taste of Aloha/c.jpg", { bytes: 2_000 }),
  file("2025-12 Old Event/d.jpg"),
  file("Windandsea Brand Assets/e.jpg", { event: null }),
  file("loose.jpg"),
];

describe("buildPlan", () => {
  it("takes only the folders with the prefix, in a stable order, and totals them", () => {
    const plan = buildPlan(files, { onlyPrefix: "2026-" });
    expect(plan.items.map((f) => f.rel)).toEqual(["2026-05 Bloomingdale's - Activation/a.jpg", "2026-05 Bloomingdale's - Activation/b.mov", "2026-06 Aloha - Taste of Aloha/c.jpg"]);
    expect(plan.totals).toMatchObject({ files: 3, bytes: 8_000, images: 2, videos: 1 });
    expect(plan.byEvent.map((e) => [e.name, e.month, e.eventDate, e.files, e.bytes])).toEqual([
      ["Bloomingdale's - Activation", "2026-05", "2026-05-16", 2, 6_000],
      ["Aloha - Taste of Aloha", "2026-06", null, 1, 2_000],
    ]);
    expect(plan.byEvent[1].from).toBe("folder");
    expect(plan.sources).toEqual({ pro_camera: 1, unknown: 2 });
    expect(plan.sections).toEqual({ events: 3 });
  });

  it("derives each event's month from all its footage, imported or not", () => {
    const done = new Set(["2026-05 Bloomingdale's - Activation/a.jpg"]);
    const plan = buildPlan(files, { onlyPrefix: "2026-" }, done);
    expect(plan.byEvent[0]).toMatchObject({ month: "2026-05", eventDate: "2026-05-16", from: "captured" });
  });

  it("estimates the AI cost: images, a little more for video sheets, none for logos, plus one call per event", () => {
    const plan = buildPlan(files, { onlyPrefix: "2026-" });
    expect(plan.totals.estimatedTagUsd).toBeCloseTo(2 * 0.004 + 0.0046 + 2 * 0.0008, 2);
    const logo = buildPlan([file("2026-05 X/mark.png", { kind: "logo" })], { onlyPrefix: "" });
    expect(logo.totals).toMatchObject({ logos: 1, images: 0 });
    expect(logo.totals.estimatedTagUsd).toBeLessThan(0.01); // only the one call for the new event
  });

  it("says why each other file is left out", () => {
    const plan = buildPlan(files, { onlyPrefix: "2026-" });
    expect(countSkips(plan.skipped)).toEqual({ already_imported: 0, deleted_in_app: 0, in_library: 0, not_selected: 1, no_event: 2, over_limit: 0, duplicate: 0 });
  });

  it("skips files already imported, so a re-run does nothing new", () => {
    const done = new Set(["2026-05 Bloomingdale's - Activation/a.jpg", "2026-06 Aloha - Taste of Aloha/c.jpg"]);
    const plan = buildPlan(files, { onlyPrefix: "2026-" }, done);
    expect(plan.items.map((f) => f.rel)).toEqual(["2026-05 Bloomingdale's - Activation/b.mov"]);
    const all = buildPlan(files, { onlyPrefix: "2026-" }, new Set(files.map((f) => f.rel)));
    expect(all.items).toEqual([]);
    expect(all.totals).toMatchObject({ files: 0, bytes: 0, estimatedTagUsd: 0 });
  });

  it("skips duplicates, naming the file they repeat", () => {
    const dups = new Map([["2026-06 Aloha - Taste of Aloha/c.jpg", "2026-06 Aloha - Taste of Aloha/z.jpg"]]);
    const plan = buildPlan(files, { onlyPrefix: "2026-" }, new Set(), dups);
    expect(plan.items).toHaveLength(2);
    expect(plan.skipped.find((s) => s.reason === "duplicate")).toMatchObject({ detail: "2026-06 Aloha - Taste of Aloha/z.jpg" });
  });

  it("--limit counts new files only and continues where the last run stopped", () => {
    const first = buildPlan(files, { onlyPrefix: "2026-", limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(countSkips(first.skipped).over_limit).toBe(1);
    const next = buildPlan(files, { onlyPrefix: "2026-", limit: 2 }, new Set(first.items.map((f) => f.rel)));
    expect(next.items.map((f) => f.rel)).toEqual(["2026-06 Aloha - Taste of Aloha/c.jpg"]);
  });

  it("knows the top folder of a path", () => {
    expect(topFolder("2026-05 X/a/b.jpg")).toBe("2026-05 X");
    expect(topFolder("loose.jpg")).toBeNull();
  });
});

describe("findDuplicates", () => {
  const top = file("2026-05 Bloomingdale's - Activation/photos/a.jpg", { bytes: 10 });
  const twin = file("2026-02 iPhone Camera Roll/2026-05 bloomingdales event (makeup date)/photos/a.jpg", { bytes: 10 });
  twin.event = { ...top.event!, fromAlias: true };
  const other = file("2026-05 Bloomingdale's - Activation/photos/b.jpg", { bytes: 10 });
  const hashes: Record<string, string> = { [top.rel]: "h1", [twin.rel]: "h1", [other.rel]: "h2" };

  it("finds the same bytes inside one event and keeps the file outside the alias folder", async () => {
    const hashed: string[] = [];
    const dups = await findDuplicates([twin, other, top], async (rel) => (hashed.push(rel), hashes[rel]));
    expect([...dups]).toEqual([[twin.rel, top.rel]]);
    expect(hashed.sort()).toEqual([other.rel, top.rel, twin.rel].sort()); // only same-size files are hashed
  });

  it("never hashes files of different sizes or events, and the keeper is stable", async () => {
    const small = file("2026-05 Bloomingdale's - Activation/photos/c.jpg", { bytes: 11 });
    const elsewhere = file("2026-06 Aloha - Taste of Aloha/photos/a.jpg", { bytes: 10 });
    const hashed: string[] = [];
    const dups = await findDuplicates([small, elsewhere, top], async (rel) => (hashed.push(rel), "same"));
    expect(dups.size).toBe(0);
    expect(hashed).toEqual([]);
    const twice = await findDuplicates([top, twin], async (rel) => hashes[rel]);
    const reversed = await findDuplicates([twin, top], async (rel) => hashes[rel]);
    expect([...twice]).toEqual([...reversed]);
  });
});

describe("files deleted in the app", () => {
  const A = "2026-05 Bloomingdale's - Activation/a.jpg";
  const B = "2026-05 Bloomingdale's - Activation/b.mov";
  const C = "2026-06 Aloha - Taste of Aloha/c.jpg";
  const opts = { onlyPrefix: "2026-" };
  const none = new Map<string, string>();

  it("skips a listed path with its own reason and counts it", () => {
    const plan = buildPlan(files, opts, new Set(), none, deletedInfo(files, new Set([A, "gone/elsewhere.jpg"]), none));
    expect(plan.items.map((f) => f.rel)).toEqual([B, C]);
    expect(plan.skipped.find((s) => s.rel === A)).toEqual({ rel: A, reason: "deleted_in_app" });
    expect(countSkips(plan.skipped)).toMatchObject({ deleted_in_app: 1, already_imported: 0 });
  });

  it("imports everything when the list is empty or not given", () => {
    expect(buildPlan(files, opts, new Set(), none, deletedInfo(files, new Set(), none)).items).toHaveLength(3);
    expect(buildPlan(files, opts).items).toHaveLength(3);
  });

  it("a file that is in the library now is already imported, not deleted", () => {
    const plan = buildPlan(files, opts, new Set([A]), none, deletedInfo(files, new Set([A]), none));
    expect(plan.skipped.find((s) => s.rel === A)?.reason).toBe("already_imported");
  });

  it("does not let a byte-identical twin take the place of a deleted file", () => {
    const twinFiles = [file("2026-05 Ev/one.jpg", { bytes: 10 }), file("2026-05 Ev/two.jpg", { bytes: 10 }), file("2026-05 Ev/three.jpg", { bytes: 99 })];
    const dups = new Map([["2026-05 Ev/two.jpg", "2026-05 Ev/one.jpg"]]); // two is the same picture as one (the keeper)
    // The keeper was deleted: its twin is skipped under the same reason (and not as a plain duplicate).
    let plan = buildPlan(twinFiles, opts, new Set(), dups, deletedInfo(twinFiles, new Set(["2026-05 Ev/one.jpg"]), dups));
    expect(plan.items.map((f) => f.rel)).toEqual(["2026-05 Ev/three.jpg"]);
    expect(countSkips(plan.skipped)).toMatchObject({ deleted_in_app: 2, duplicate: 0 });
    // The twin was the one deleted: the keeper is not imported in its place either.
    plan = buildPlan(twinFiles, opts, new Set(), dups, deletedInfo(twinFiles, new Set(["2026-05 Ev/two.jpg"]), dups));
    expect(plan.items.map((f) => f.rel)).toEqual(["2026-05 Ev/three.jpg"]);
    expect(countSkips(plan.skipped)).toMatchObject({ deleted_in_app: 2, duplicate: 0 });
  });
});

describe("files identified by their contents (MD5)", () => {
  const A = "2026-05 Bloomingdale's - Activation/a.jpg";
  const B = "2026-05 Bloomingdale's - Activation/b.mov";
  const C = "2026-06 Aloha - Taste of Aloha/c.jpg";
  const opts = { onlyPrefix: "2026-" };
  const none = new Map<string, string>();
  const [H_A, H_B, H_C] = ["a", "b", "c"].map((c) => c.repeat(32));
  const prints = (over: Partial<Fingerprints> = {}): Fingerprints => ({ byRel: new Map([[A, H_A], [B, H_B], [C, H_C]]), inLibrary: new Set(), deleted: new Set(), ...over });

  it("skips a file whose contents are already in the library, whatever its path", () => {
    const plan = buildPlan(files, opts, new Set(), none, undefined, prints({ inLibrary: new Set([H_B]) }));
    expect(plan.items.map((f) => f.rel)).toEqual([A, C]);
    expect(plan.skipped.find((s) => s.rel === B)).toEqual({ rel: B, reason: "in_library" });
    expect(countSkips(plan.skipped).in_library).toBe(1);
  });

  it("skips a file whose contents were deleted in the app, as deleted_in_app", () => {
    const plan = buildPlan(files, opts, new Set(), none, undefined, prints({ deleted: new Set([H_C]) }));
    expect(plan.items.map((f) => f.rel)).toEqual([A, B]);
    expect(plan.skipped.find((s) => s.rel === C)?.reason).toBe("deleted_in_app");
  });

  it("calls it 'in the library' when the contents are on both lists, and judges nothing without fingerprints", () => {
    const both = buildPlan(files, opts, new Set(), none, undefined, prints({ inLibrary: new Set([H_A]), deleted: new Set([H_A]) }));
    expect(both.skipped.find((s) => s.rel === A)?.reason).toBe("in_library");
    expect(buildPlan(files, opts, new Set(), none, undefined, { byRel: new Map(), inLibrary: new Set([H_A]), deleted: new Set([H_A]) }).items).toHaveLength(3);
  });

  it("still skips by path first, and a file already imported by path is not judged by contents", () => {
    const plan = buildPlan(files, opts, new Set([A]), none, undefined, prints({ inLibrary: new Set([H_A]) }));
    expect(plan.skipped.find((s) => s.rel === A)?.reason).toBe("already_imported");
  });

  it("--include-deleted (both lists empty) brings a deleted file back, but a file still in the library stays out", () => {
    const plan = buildPlan(files, opts, new Set(), none, deletedInfo(files, new Set(), none), prints({ inLibrary: new Set([H_A]), deleted: new Set() }));
    expect(plan.items.map((f) => f.rel)).toEqual([B, C]);
  });

  it("only files not matched by path need a fingerprint", () => {
    const need = needsFingerprint(files, opts, new Set([A]), none, deletedInfo(files, new Set([B]), none));
    expect(need.map((f) => f.rel)).toEqual([C]);
  });

  it("--include-deleted takes paths and fingerprints off the lists, only for files now in the library", () => {
    const p = prints();
    const gone = broughtBack(
      files.filter((f) => [A, B, C].includes(f.rel)),
      p,
      { paths: new Set([A, B]), hashes: new Set([H_A, H_B, H_C]) },
      { paths: new Set([A, C]), hashes: new Set([H_A, H_C]) },
    );
    expect(gone.paths).toEqual([A]);
    expect(new Set(gone.hashes)).toEqual(new Set([H_A, H_C]));
  });
});
