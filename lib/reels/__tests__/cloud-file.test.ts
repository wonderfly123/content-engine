import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));

import { markedStale, replaceKey } from "../stores/cloud-file";
import type { UploadedCut } from "../stores/types";

const NOW = new Date("2026-12-03T12:00:00Z");
const stamp = { path: "previews/a2.mp4", size: 9, mtimeMs: 1 };
const base: UploadedCut = { id: "a", title: "A", seconds: 30, mode: "music", stage: "final_review", preview: "k1", final: "k1", mediaId: "m1", note: "keep", local: { preview: "previews/a.mp4" } };

describe("replaceKey", () => {
  it("makes the new key current, bumps the version, and keeps the review state", () => {
    const next = replaceKey({ cut: base, history: [], version: 1 }, "preview", "k2", "m2", stamp, NOW);
    expect(next.version).toBe(2);
    expect(next.cut).toMatchObject({ preview: "k2", mediaId: "m2", final: "k1", stage: "final_review", note: "keep", local: { preview: "previews/a.mp4", uploaded: { preview: stamp } } });
    // k1 is still the finished file: not history yet.
    expect(next.history).toEqual([]);
  });

  it("moves a key no field uses any more to history", () => {
    const first = replaceKey({ cut: base, history: [], version: 1 }, "preview", "k2", "m2", stamp, NOW);
    const second = replaceKey(first, "final", "k3", "m3", { ...stamp, path: "finals/a.mp4" }, NOW);
    expect(second.cut).toMatchObject({ final: "k3", finalMediaId: "m3" });
    expect(second.history).toEqual([{ version: 2, key: "k1", mediaId: "m1", replacedAt: NOW.toISOString() }]);
    const third = replaceKey(second, "preview", "k4", "m4", stamp, NOW);
    expect(third.history.map((h) => [h.version, h.key, h.mediaId])).toEqual([[2, "k1", "m1"], [3, "k2", "m2"]]);
  });

  it("clears the stale mark for the file it replaced only", () => {
    const stale = markedStale(markedStale(base, "preview", "down", NOW), "final", "down", NOW);
    expect(stale.cloudStale).toMatchObject({ preview: true, final: true, error: "down" });
    const one = replaceKey({ cut: stale, history: [], version: 1 }, "preview", "k2", "m2", stamp, NOW);
    expect(one.cut.cloudStale).toMatchObject({ final: true });
    expect(one.cut.cloudStale?.preview).toBeUndefined();
    const both = replaceKey(one, "final", "k3", "m3", stamp, NOW);
    expect(both.cut.cloudStale).toBeUndefined();
  });
});
