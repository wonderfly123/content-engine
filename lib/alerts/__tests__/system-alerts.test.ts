import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??=
    "0000000000000000000000000000000000000000000000000000000000000000";
});

// Lazy import so env stubs above land first.
import { listSystemAlerts } from "../system-alerts";

interface Row {
  [k: string]: unknown;
}

/**
 * Minimal DB stub for these tests — production code only calls
 * `select(cols).from(table).where(...).orderBy(...).limit(n)` so we only
 * need to honour the chain. We discriminate the three sources by the
 * column set passed to `select`, which is stable and unique per source.
 */
function makeDb(seed: {
  jobs: Row[];
  conns: Row[];
  posts: Row[];
  edits?: Row[];
  clips?: Row[];
  tagging?: Row[];
  comments?: Row[];
}): { select: () => unknown } {
  return {
    select(cols: Record<string, unknown> = {}) {
      // Detect source by a column key unique to each branch.
      let bucket: Row[];
      if ("waiting" in cols) bucket = seed.comments ?? [];
      else if ("describeStatus" in cols || ("label" in cols && "error" in cols)) bucket = seed.tagging ?? [];
      else if ("editError" in cols) bucket = seed.edits ?? [];
      else if ("optimizeError" in cols) bucket = seed.clips ?? [];
      else if ("lastError" in cols) bucket = seed.jobs;
      else if ("connectedAt" in cols && "status" in cols) bucket = seed.conns;
      else bucket = seed.posts;

      const builder = {
        from: () => builder,
        where: () => builder,
        innerJoin: () => builder,
        groupBy: () => builder,
        orderBy: () => builder,
        limit: async () => bucket,
      };
      return builder;
    },
  };
}

describe("listSystemAlerts", () => {
  it("aggregates failed jobs, expired channels, and failed posts", async () => {
    const now = new Date();
    const db = makeDb({
      jobs: [
        {
          id: "j1",
          kind: "research_pull",
          brandId: "b1",
          lastError: "Service 500",
          completedAt: now,
          scheduledFor: now,
        },
      ],
      conns: [
        {
          id: "c1",
          brandId: "b1",
          channel: "instagram",
          status: "expired",
          connectedAt: now,
        },
      ],
      posts: [
        {
          id: "p1",
          brandId: "b1",
          channel: "facebook",
          publishError: "Token expired",
          lastErrorAt: now,
          updatedAt: now,
        },
      ],
    });

    // @ts-expect-error — test double for the Drizzle handle
    const alerts = await listSystemAlerts({ db });
    expect(alerts).toHaveLength(3);
    const kinds = alerts.map((a) => a.kind).sort();
    expect(kinds).toEqual([
      "channel_disconnected",
      "job_failed",
      "post_failed",
    ]);
  });

  it("scopes by brandId when supplied (test relies on production WHERE)", async () => {
    // The fake DB doesn't filter by predicate, but if the caller passes a
    // brand we still expect the function to surface only what the bucket
    // contains. We instead verify the brand is propagated onto results.
    const db = makeDb({
      jobs: [],
      conns: [
        {
          id: "c1",
          brandId: "b2",
          channel: "facebook",
          status: "revoked",
          connectedAt: new Date(),
        },
      ],
      posts: [],
    });
    // @ts-expect-error
    const alerts = await listSystemAlerts({ db, brandId: "b2" });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]!.brandId).toBe("b2");
    expect(alerts[0]!.title).toMatch(/Facebook/);
  });

  it("dedupes by kind+entityId", async () => {
    // Same job appearing twice in the bucket only surfaces once.
    const now = new Date();
    const job = {
      id: "dup",
      kind: "publish",
      brandId: null,
      lastError: "boom",
      completedAt: now,
      scheduledFor: now,
    };
    const db = makeDb({ jobs: [job, job], conns: [], posts: [] });
    // @ts-expect-error
    const alerts = await listSystemAlerts({ db });
    expect(alerts).toHaveLength(1);
  });

  it("returns nothing for a caller with no brands, whatever the tables hold", async () => {
    const now = new Date();
    const db = makeDb({
      jobs: [{ id: "j1", kind: "publish", brandId: "b1", lastError: "x", completedAt: now, scheduledFor: now }],
      conns: [],
      posts: [],
    });
    // @ts-expect-error
    const alerts = await listSystemAlerts({ db, brandIds: [] });
    expect(alerts).toEqual([]);
  });

  it("returns empty when no failures exist", async () => {
    const db = makeDb({ jobs: [], conns: [], posts: [] });
    // @ts-expect-error
    const alerts = await listSystemAlerts({ db });
    expect(alerts).toEqual([]);
  });

  it("orders newest first", async () => {
    const older = new Date("2026-01-01T00:00:00Z");
    const newer = new Date("2026-05-01T00:00:00Z");
    const db = makeDb({
      jobs: [
        {
          id: "j-old",
          kind: "publish",
          brandId: "b",
          lastError: "x",
          completedAt: older,
          scheduledFor: older,
        },
      ],
      conns: [],
      posts: [
        {
          id: "p-new",
          brandId: "b",
          channel: "instagram",
          publishError: "y",
          lastErrorAt: newer,
          updatedAt: newer,
        },
      ],
    });
    // @ts-expect-error
    const alerts = await listSystemAlerts({ db });
    expect(alerts[0]!.id).toBe("post_failed:p-new");
    expect(alerts[1]!.id).toBe("job_failed:j-old");
  });

  it("lists a failed edit with the worker's reason, and a clip kept at full size", async () => {
    const now = new Date();
    const db = makeDb({
      jobs: [],
      conns: [],
      posts: [],
      edits: [{ id: "e1", brandId: "b1", conversationId: "t1", editError: "The editor could not run (CLIJSONDecodeError).", finishedAt: now, updatedAt: now }],
      clips: [{ id: "m1", brandId: "b1", conversationId: "t1", filename: "IMG_1.mov", optimizeError: "Optimizing took too long.", updatedAt: new Date(now.getTime() - 1000) }],
    });
    const alerts = await listSystemAlerts({ db: db as never });
    expect(alerts.map((a) => a.id)).toEqual(["edit_failed:e1", "clip_not_shrunk:m1"]);
    expect(alerts[0]).toMatchObject({ kind: "edit_failed", detail: "The editor could not run (CLIJSONDecodeError).", entityId: "t1" });
    expect(alerts[1]).toMatchObject({ kind: "clip_not_shrunk", title: "IMG_1.mov was kept at full size", detail: "Optimizing took too long." });
  });

  it("lists library uploads whose tagging failed, with the recorded reason", async () => {
    const now = new Date();
    const db = makeDb({ jobs: [], conns: [], posts: [], tagging: [{ id: "a1", brandId: "b1", label: "Cart setup", error: "No frames could be made for this video.", createdAt: now }] });
    const alerts = await listSystemAlerts({ brandId: "b1", db: db as never });
    expect(alerts).toEqual([expect.objectContaining({ id: "tagging_failed:a1", kind: "tagging_failed", brandId: "b1", entityId: "a1", detail: "Cart setup: No frames could be made for this video." })]);
  });
});
