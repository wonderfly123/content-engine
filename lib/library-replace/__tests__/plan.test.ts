/** Replacing library originals: the sidecar, the planner's checks (every skip reason), the command lines and the copy's key. Pure. */
import { describe, expect, it } from "vitest";
import { parseRemoveArgs, parseReplaceArgs } from "../args";
import { etagMatches } from "../execute";
import { buildPlan, planItem, SKIP_TEXT, type AssetFacts, type CopyEntry, type DbFacts, type SkipReason } from "../plan";
import { parseRemovalList } from "../remove";
import { parseSidecar, type Sidecar } from "../sidecar";
import { buildLibraryCopyKey } from "@/lib/storage/keys";

const WS = "11111111-1111-4111-8111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const KEY = `ws/${WS}/library/${ID}-clip.mov`;

function rawSidecar(over: Record<string, unknown> = {}) {
  return {
    source: { file: "x.mov", size_bytes: 100_000_000, duration: 12.5, fps: 29.97, width: 3840, height: 2160 },
    decision: "copy made",
    settings: { crf: 20, max_seconds: null },
    output_bytes: 20_000_000,
    checks: { duration_ok: true, fps_ok: true, audio_ok: true, all_ok: true },
    ...over,
  };
}
const sidecar = (over: Record<string, unknown> = {}): Sidecar => {
  const p = parseSidecar(rawSidecar(over));
  if (!p.ok) throw new Error(p.error);
  return p.sidecar;
};
const entry = (over: Partial<CopyEntry> = {}, side: Record<string, unknown> = {}): CopyEntry => ({
  id: ID, sidecar: sidecar(side), sidecarError: null, copyPath: `/x/copies/${ID}.mp4`, copyBytes: 20_000_000,
  probe: { durationSec: 12.5, fps: 29.97, width: 1920, height: 1080 }, probeError: null, ...over,
});
const asset = (over: Partial<AssetFacts> = {}): AssetFacts => ({
  id: ID, kind: "video", archived: false, storageUrl: `r2://${KEY}`, sizeBytes: 100_000_000, contentMd5: null, durationSec: 13, width: 3840, height: 2160, mimeType: "video/quicktime", mediaObjectId: null, ...over,
});
const facts = (a: Partial<AssetFacts> | null = {}, active: DbFacts["active"] = null): DbFacts => ({ asset: a === null ? null : asset(a), active });
const reasons = (e: CopyEntry, db?: DbFacts): SkipReason[] => planItem(e, WS, db).reasons;

describe("parseSidecar", () => {
  it("reads the batch's sidecar", () => {
    const s = sidecar({ asset_id: ID.toUpperCase() });
    expect(s).toMatchObject({ assetId: ID, decision: "copy", checksOk: true, outputBytes: 20_000_000, source: { sizeBytes: 100_000_000, durationSec: 12.5, fps: 29.97, key: null, md5: null } });
  });
  it("knows the decisions, including a partial encode", () => {
    expect(sidecar({ decision: "keep as is" }).decision).toBe("keep");
    expect(sidecar({ decision: "failed" }).decision).toBe("failed");
    expect(sidecar({ decision: "copy made (first 4 s only)" }).decision).toBe("partial");
    expect(sidecar({ settings: { max_seconds: 4 } }).decision).toBe("partial");
    expect(sidecar({ decision: "something else" }).decision).toBe("unknown");
  });
  it("names the checks that did not pass", () => {
    const s = sidecar({ checks: { duration_ok: true, color_ok: false, all_ok: false } });
    expect(s.checksOk).toBe(false);
    expect(s.failedChecks).toEqual(["color_ok"]);
  });
  it("refuses a sidecar without source facts or size", () => {
    expect(parseSidecar([]).ok).toBe(false);
    expect(parseSidecar({ decision: "copy made" }).ok).toBe(false);
    expect(parseSidecar({ source: { size_bytes: 0 } }).ok).toBe(false);
  });
});

describe("planItem: the folder's checks", () => {
  it("replaces a good copy and shows its saving and resolution change", () => {
    const i = planItem(entry(), WS, facts());
    expect(i).toMatchObject({ status: "replace", reasons: [], currentBytes: 100_000_000, newBytes: 20_000_000, savingBytes: 80_000_000, fromSize: "3840x2160", toSize: "1920x1080", oldKey: KEY });
    expect(i.flags).toContain("resolution 3840x2160 -> 1920x1080");
  });
  it("skips every case the batch did not make a usable copy for", () => {
    expect(reasons(entry({ sidecar: null, sidecarError: "unreadable" }))).toEqual(["bad_sidecar"]);
    expect(reasons(entry({ copyPath: null, copyBytes: null }, { decision: "keep as is" }))).toEqual(["kept_as_is"]);
    expect(reasons(entry({ copyPath: null, copyBytes: null }, { decision: "failed" }))).toEqual(["copy_failed"]);
    expect(reasons(entry({}, { decision: "copy made (first 4 s only)" }))).toContain("partial_copy");
    expect(reasons(entry({}, { decision: "maybe" }))).toContain("unknown_decision");
    expect(reasons(entry({ copyPath: null, copyBytes: null }))).toEqual(["copy_missing"]);
    expect(reasons(entry({ copyBytes: 19_000_000 }))).toContain("copy_not_the_checked_one");
    expect(reasons(entry({}, { checks: { all_ok: false, color_ok: false } }))).toContain("checks_failed");
    expect(reasons(entry({}, { checks: undefined }))).toContain("no_checks");
    expect(reasons(entry({ probe: null, probeError: "bad" }))).toContain("unreadable_copy");
    expect(reasons(entry({}, { asset_id: "33333333-3333-4333-8333-333333333333" }))).toContain("id_mismatch");
  });
  it("refuses a copy longer or shorter than the original by more than one frame", () => {
    const frame = 1 / 29.97;
    expect(reasons(entry({ probe: { durationSec: 12.5 + frame, fps: 29.97, width: 1920, height: 1080 } }))).toEqual([]);
    expect(reasons(entry({ probe: { durationSec: 12.5 + frame + 0.03, fps: 29.97, width: 1920, height: 1080 } }))).toContain("duration_mismatch");
    expect(reasons(entry({ probe: { durationSec: 12.5 - frame - 0.03, fps: 29.97, width: 1920, height: 1080 } }))).toContain("duration_mismatch");
    expect(reasons(entry({ probe: { durationSec: 6, fps: 29.97, width: 1920, height: 1080 } }))).toContain("duration_mismatch");
  });
  it("refuses a changed frame rate", () => {
    expect(reasons(entry({ probe: { durationSec: 12.5, fps: 25, width: 1920, height: 1080 } }))).toContain("fps_mismatch");
  });
  it("refuses a copy that is not smaller, by the sidecar's and by the row's size", () => {
    expect(reasons(entry({ copyBytes: 100_000_000 }, { output_bytes: 100_000_000 }))).toContain("not_smaller");
    expect(reasons(entry(), facts({ sizeBytes: 20_000_000 }))).toContain("not_smaller");
  });
  it("flags, without refusing, a sidecar that names no asset and a dry run without the database", () => {
    const i = planItem(entry(), WS);
    expect(i.status).toBe("replace");
    expect(i.flags).toEqual(expect.arrayContaining(["sidecar names no asset id (file name used)", "asset row not checked (add --check-db)"]));
  });
});

describe("planItem: the asset row's checks", () => {
  it("skips an asset that is not in this brand, not a video, archived, a chat clip or not on this workspace's R2", () => {
    expect(reasons(entry(), facts(null))).toContain("not_found");
    expect(reasons(entry(), facts({ kind: "image" }))).toContain("not_video");
    expect(reasons(entry(), facts({ archived: true }))).toContain("archived");
    expect(reasons(entry(), facts({ mediaObjectId: crypto.randomUUID() }))).toContain("chat_clip");
    expect(reasons(entry(), facts({ storageUrl: "https://files.test/x.mov" }))).toContain("not_on_r2");
    expect(reasons(entry(), facts({ storageUrl: `r2://ws/${crypto.randomUUID()}/library/x.mov` }))).toContain("not_on_r2");
    expect(reasons(entry(), facts({ storageUrl: `r2://ws/${WS}/library/../x.mov` }))).toContain("not_on_r2");
  });
  it("refuses an asset whose file changed since the copy was made (size, key or MD5)", () => {
    expect(reasons(entry(), facts({ sizeBytes: 99_000_000 }))).toContain("changed_since_copy");
    expect(reasons(entry({}, { source: { size_bytes: 100_000_000, duration: 12.5, fps: 29.97, key: `ws/${WS}/library/other.mov` } }), facts())).toContain("changed_since_copy");
    expect(reasons(entry({}, { source_md5: "a".repeat(32) }), facts({ contentMd5: "b".repeat(32) }))).toContain("changed_since_copy");
    expect(reasons(entry({}, { source_md5: "a".repeat(32) }), facts({ contentMd5: "a".repeat(32) }))).toEqual([]);
  });
  it("refuses a copy whose length does not match the asset's recorded length", () => {
    expect(reasons(entry(), facts({ durationSec: 20 }))).toContain("asset_duration_mismatch");
  });
  it("flags an original over 2 GB (no size on the row) for the R2 check at --execute", () => {
    expect(planItem(entry(), WS, facts({ sizeBytes: null })).flags).toContain("size not on the row (over 2 GB): checked against R2 at --execute");
  });
  it("reports an asset already pointing at its copy as already replaced, and one pointing elsewhere as refused", () => {
    const active = { id: "s", oldKey: KEY, oldSizeBytes: 100_000_000, newKey: `ws/${WS}/library/${ID}-copy-${"c".repeat(32)}.mp4`, newMd5: "c".repeat(32), newSizeBytes: 20_000_000, oldRemovedAt: null, replacedAt: new Date(), webCopyResetAt: null, picturesStatus: "pending" };
    expect(planItem(entry(), WS, facts({ storageUrl: `r2://${active.newKey}`, sizeBytes: 20_000_000 }, active)).status).toBe("already_replaced");
    expect(reasons(entry(), facts({}, active))).toContain("replaced_elsewhere");
  });
  it("has a sentence for every reason", () => {
    for (const text of Object.values(SKIP_TEXT)) expect(text.length).toBeGreaterThan(5);
  });
});

describe("buildPlan", () => {
  it("totals the swaps, counts skips, and stops at --limit", () => {
    const other = "33333333-3333-4333-8333-333333333333";
    const third = "44444444-4444-4444-8444-444444444444";
    const plan = buildPlan([entry(), entry({ id: other }), entry({ id: third, copyPath: null, copyBytes: null }, { decision: "keep as is" })], WS, undefined, 1);
    expect(plan.totals).toMatchObject({ replace: 1, skipped: 1, currentBytes: 100_000_000, newBytes: 20_000_000, savingBytes: 80_000_000 });
    expect(plan.overLimit).toBe(1);
    expect(plan.skips).toEqual({ kept_as_is: 1 });
  });
});

describe("command lines", () => {
  it("needs a folder and a brand, and --only for --undo", () => {
    expect(parseReplaceArgs(["--brand", "x"]).ok).toBe(false);
    expect(parseReplaceArgs(["--dir", "d"]).ok).toBe(false);
    expect(parseReplaceArgs(["--brand", "x", "--undo"]).ok).toBe(false);
    expect(parseReplaceArgs(["--brand", "x", "--undo", "--only", ID, "--dir", "d"]).ok).toBe(false);
    expect(parseReplaceArgs(["--brand", "x", "--dir", "d", "--only", "all"]).ok).toBe(false);
    const ok = parseReplaceArgs(["--brand", "x", "--dir", "d", "--only", `${ID.toUpperCase()},${ID}`, "--limit", "3", "--check-db"]);
    expect(ok).toEqual({ ok: true, args: expect.objectContaining({ dir: "d", only: [ID], limit: 3, checkDb: true, execute: false }) });
  });
  it("removal needs a brand and a list", () => {
    expect(parseRemoveArgs(["--list", "f"]).ok).toBe(false);
    expect(parseRemoveArgs(["--brand", "x"]).ok).toBe(false);
    expect(parseRemoveArgs(["--brand", "x", "--list", "f", "--all"]).ok).toBe(false);
  });
  it("the removal list takes asset ids only: no wildcard, no all", () => {
    expect(parseRemovalList(`# approved\n${ID}\n\n${ID.toUpperCase()}  # again\n`)).toEqual({ ok: true, ids: [ID] });
    expect(parseRemovalList("*").ok).toBe(false);
    expect(parseRemovalList("all").ok).toBe(false);
    expect(parseRemovalList(`${ID}\nws/x/library/*`).ok).toBe(false);
    expect(parseRemovalList("# nothing\n").ok).toBe(false);
  });
});

describe("the copy's key and ETag", () => {
  it("is derived from the asset and the copy's MD5, in the workspace's library", () => {
    expect(buildLibraryCopyKey({ workspaceId: WS, assetId: ID, md5: "a".repeat(32) })).toBe(`ws/${WS}/library/${ID}-copy-${"a".repeat(32)}.mp4`);
    expect(() => buildLibraryCopyKey({ workspaceId: WS, assetId: ID, md5: "../x" })).toThrow();
    expect(() => buildLibraryCopyKey({ workspaceId: "x", assetId: ID, md5: "a".repeat(32) })).toThrow();
  });
  it("compares a single-part ETag with the MD5 and accepts a multipart one on size alone", () => {
    expect(etagMatches(`"${"a".repeat(32)}"`, "a".repeat(32))).toEqual({ ok: true, checked: true });
    expect(etagMatches(`"${"b".repeat(32)}"`, "a".repeat(32))).toEqual({ ok: false, checked: true });
    expect(etagMatches(`"${"b".repeat(32)}-3"`, "a".repeat(32))).toEqual({ ok: true, checked: false });
  });
});
