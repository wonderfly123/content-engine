/**
 * The posting tools (lib/mcp/tools/posting.ts): the switch and role in front of them, what accept_cut refuses, what a
 * schedule_cuts row works out (times with a stated time zone, dry runs, one row failing alone) and unschedule_cut.
 * The app's own accept and schedule code runs, over an in-memory database.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedCloudReelCut, seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

const world = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  delete process.env.CF_RENDER_URL;
  return { approvals: [] as Array<{ ref: string; input: Record<string, unknown> }>, approveError: {} as Record<string, Error>, accepts: [] as Array<{ input: Record<string, unknown> }>, beforeAccept: null as null | (() => Promise<void>) };
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("../first-use", () => ({ recordConnectorUse: async () => {}, hasUsedConnector: async () => false }));
// The real functions, watched: what they were called with, and a way to make one fail.
vi.mock("@/lib/reels/schedule-row", async () => {
  const actual = await vi.importActual<typeof import("@/lib/reels/schedule-row")>("@/lib/reels/schedule-row");
  return {
    ...actual,
    approveCut: async (...args: Parameters<typeof actual.approveCut>) => {
      world.approvals.push({ ref: args[1], input: args[2] as never });
      const fail = world.approveError[args[1]];
      if (fail) throw fail;
      return actual.approveCut(...args);
    },
  };
});
vi.mock("@/lib/reels/stores/review", async () => {
  const actual = await vi.importActual<typeof import("@/lib/reels/stores/review")>("@/lib/reels/stores/review");
  return {
    ...actual,
    acceptCut: async (...args: Parameters<typeof actual.acceptCut>) => {
      world.accepts.push({ input: args[2] as never });
      await world.beforeAccept?.();
      return actual.acceptCut(...args);
    },
  };
});

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { zonedInstant } from "@/lib/conversations/post-time";
import type { OrganizationRole } from "@/lib/auth/roles";
import { listUploadedForConnector } from "@/lib/reels/uploaded-list";
import { defaultMcpAccess, mcpAccessPatchSchema, parseMcpAccess, refusalMessage, type McpLevel } from "../access";
import { registerTools } from "../registry";
import { CHANGES_ASKED, NOT_IN_REVIEW, offsetInstant, ROW_FAILED, timingOf, VOICE_IN_APP, wallClock } from "../tools/posting-rules";
import { postingTools } from "../tools/posting";

let db: TestDb;
let a: Seeded;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  world.approvals.length = 0;
  world.accepts.length = 0;
  world.approveError = {};
  world.beforeAccept = null;
});

type Out = Record<string, any>;
async function call(name: string, args: Out, opts: { role?: OrganizationRole; posting?: McpLevel } = {}): Promise<{ error?: string; out: Out }> {
  const role = opts.role ?? "brand_admin";
  const runs = new Map<string, (a: Out) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>>();
  registerTools({ registerTool: (n: string, _c: never, run: never) => void runs.set(n, run) } as unknown as McpServer, postingTools, {
    requireUser: async () => a.user,
    requireWorkspace: async () => ({ workspaceId: a.workspaceId, role }),
    requireBrand: async () => ({ id: a.brandId, slug: a.slug, name: "Alpha brand", workspaceId: a.workspaceId, role }),
    getMcpAccess: async () => ({ ...defaultMcpAccess(), posting: opts.posting ?? "write" }),
  });
  const res = await runs.get(name)!({ brand: a.slug, ...args });
  const text = res.content[0].text;
  return res.isError ? { error: text, out: {} } : { out: JSON.parse(text) };
}

const stored = async (ref: string) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0].cut;
async function change(ref: string, patch: Out) {
  await db.update(schema.reelCuts).set({ cut: { ...(await stored(ref)), ...patch } as never }).where(eq(schema.reelCuts.id, ref));
}
/** Another cut in Final review, a copy of the first. */
async function another(from: string, cutId: string, patch: Out = {}): Promise<string> {
  const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, from));
  const id = crypto.randomUUID();
  await db.insert(schema.reelCuts).values({ ...row, id, cutId, cut: { ...row.cut, id: cutId, ...patch } as never });
  return id;
}
const postCount = async () => (await db.select().from(schema.posts)).length;
const WHEN = "2030-07-15T09:00:00-05:00";

describe("the Posting switch", () => {
  it("is off by default, also for stored settings without it, and has no read level", () => {
    expect(defaultMcpAccess().posting).toBe("off");
    expect(parseMcpAccess({ reels: "write" }).posting).toBe("off");
    expect(parseMcpAccess({ posting: "read" }).posting).toBe("off");
    expect(parseMcpAccess({ posting: "write" }).posting).toBe("write");
    expect(mcpAccessPatchSchema.safeParse({ posting: "write" }).success).toBe(true);
    expect(mcpAccessPatchSchema.safeParse({ posting: "off" }).success).toBe(true);
    expect(mcpAccessPatchSchema.safeParse({ posting: "read" }).success).toBe(false);
  });
  it("refuses every posting tool while off, and an editor even when on", async () => {
    const ref = await seedReelCut(db, a, "Alpha", "final_review");
    for (const [name, args] of [["accept_cut", { cut_ref: ref }], ["schedule_cuts", { rows: [{ cut_ref: ref, now: true, place: "grid" }] }], ["unschedule_cut", { cut_ref: ref }]] as const) {
      expect((await call(name, args, { posting: "off" })).error).toBe(refusalMessage("posting", "write"));
      expect((await call(name, args, { role: "editor" })).error).toMatch(/^Only a brand admin/);
    }
    expect(refusalMessage("posting", "write")).toMatch(/^Posting from Claude is turned off for this organization/);
    expect(await postCount()).toBe(1);
    expect(world.approvals).toEqual([]);
    expect(world.accepts).toEqual([]);
  });
});

describe("accept_cut", () => {
  it("moves a cut to Final review with no trim, voice or local files", async () => {
    const ref = await seedReelCut(db, a, "Alpha");
    const r = await call("accept_cut", { cut_ref: ref });
    expect(r.out).toMatchObject({ cut_ref: ref, stage: "final_review", finishing: false });
    expect(world.accepts[0].input).toEqual({ keep: null, voice: false, hook: "", placement: null, style: null, audio: null });
  });
  it.each([
    ["changes requested", { changesRequested: true }, CHANGES_ASKED],
    ["a note", { note: "slower" }, CHANGES_ASKED],
    ["a clip note", { clipNotes: [{ text: "swap" }] }, CHANGES_ASKED],
    ["a saved trim", { edits: { keep: [{ from: 0, to: 5 }], seconds: 5 } }, CHANGES_ASKED],
    ["a voice-over in the video", { clips: { list: [], voice: { key: "k" } } }, VOICE_IN_APP],
    ["a voice-over being uploaded", { clips: { list: [], voiceUpload: { key: "k" } } }, VOICE_IN_APP],
    ["a voice-over on the computer", { local: { voiceover: "vo/a.webm" } }, VOICE_IN_APP],
  ])("refuses %s before accepting", async (_what, patch, message) => {
    const ref = await seedReelCut(db, a, "Alpha");
    await change(ref, patch);
    const before = await stored(ref);
    expect((await call("accept_cut", { cut_ref: ref })).error).toBe(message);
    expect(world.accepts).toEqual([]);
    expect(await stored(ref)).toEqual(before);
  });
  it("keeps a note added between the check and the accept", async () => {
    const ref = await seedReelCut(db, a, "Alpha");
    world.beforeAccept = () => change(ref, { note: "wait" });
    expect((await call("accept_cut", { cut_ref: ref })).error).toBe(CHANGES_ASKED);
    expect(await stored(ref)).toMatchObject({ stage: "cut_review", note: "wait" });
  });
  it("preselects what the review page does: the burned text where the app cannot change it", async () => {
    const { cutId } = await seedCloudReelCut(db, a, "Alpha");
    await change(cutId, { hook: "Suggested", hookBurned: "" });
    await call("accept_cut", { cut_ref: cutId });
    expect(world.accepts[0].input.hook).toBe("");
  });
  it("lets list_cuts tell a cut still being finished from one in Final review", async () => {
    const ref = await seedReelCut(db, a, "Alpha");
    const scope = { workspaceId: a.workspaceId, brandId: a.brandId, userId: a.user.userId };
    const listed = async () => (await listUploadedForConnector(scope)).find((c) => c.cutRef === ref)!;
    expect((await listed()).finishing).toBeUndefined();
    await change(ref, { slides: [], kind: "carousel", pictureRender: { jobId: "j", requestedAt: new Date().toISOString(), by: a.user.userId, slides: [] } });
    expect((await listed()).finishing).toBe(true);
  });
  it("limits the opening text and says when a cut is not waiting", async () => {
    const ref = await seedReelCut(db, a, "Alpha", "final_review");
    expect((await call("accept_cut", { cut_ref: ref, hook: "x".repeat(121) })).error).toMatch(/120 characters/);
    expect((await call("accept_cut", { cut_ref: ref })).error).toBe("This cut is not waiting for review.");
    expect((await call("accept_cut", { cut_ref: crypto.randomUUID() })).error).toBe(NOT_IN_REVIEW);
  });
});

describe("times", () => {
  const cases: Array<[string, string, string, string | null]> = [
    ["2030-01-15", "09:00", "America/Chicago", "2030-01-15T15:00:00.000Z"],
    ["2030-07-15", "09:00", "America/Chicago", "2030-07-15T14:00:00.000Z"],
    ["2030-03-10", "03:00", "America/Chicago", "2030-03-10T08:00:00.000Z"],
    ["2030-03-10", "02:30", "America/Chicago", null],
    ["2030-11-03", "01:30", "America/Chicago", "2030-11-03T06:30:00.000Z"],
    ["2030-01-15", "09:00", "Australia/Sydney", "2030-01-14T22:00:00.000Z"],
    ["2030-07-15", "09:00", "Australia/Sydney", "2030-07-14T23:00:00.000Z"],
    ["2030-07-15", "09:00", "Asia/Kolkata", "2030-07-15T03:30:00.000Z"],
    ["2030-10-27", "01:30", "Europe/London", "2030-10-27T00:30:00.000Z"],
    ["2030-03-31", "02:30", "Europe/Berlin", null],
    ["2030-04-07", "02:30", "Australia/Sydney", "2030-04-06T15:30:00.000Z"],
  ];
  it("turns a date and time in a zone into the right instant, whatever zone the server is in", () => {
    const was = process.env.TZ;
    try {
      for (const tz of ["UTC", "Asia/Tokyo", "America/Los_Angeles"]) {
        process.env.TZ = tz;
        for (const [date, time, zone, iso] of cases) expect(zonedInstant(date, time, zone)?.toISOString() ?? null, `${tz}: ${date} ${time} ${zone}`).toBe(iso);
        expect(wallClock(new Date("2030-07-15T14:00:00Z"), "America/Chicago")).toContain("9:00 AM CDT");
      }
    } finally {
      if (was === undefined) delete process.env.TZ;
      else process.env.TZ = was;
    }
  });
  it("wants an offset on `when`, a real day, and exactly one timing", () => {
    expect(offsetInstant("2030-07-15T09:00:00")).toBeNull();
    expect(offsetInstant("2030-07-15")).toBeNull();
    expect(offsetInstant("2030-02-30T09:00:00Z")).toBeNull();
    expect(offsetInstant("2030-07-15T09:00:00-05:00")?.toISOString()).toBe("2030-07-15T14:00:00.000Z");
    const now = new Date("2030-01-01T00:00:00Z");
    const plan = { date: "2030-07-15", time: "09:00", mode: "normal" as const, collaborators: [] };
    expect(timingOf({}, plan, now)).toMatchObject({ ok: false, problem: expect.stringMatching(/exactly one/) });
    expect(timingOf({ now: true, when: WHEN }, plan, now)).toMatchObject({ ok: false, problem: expect.stringMatching(/exactly one/) });
    expect(timingOf({ when: "2030-07-15T09:00" }, plan, now)).toMatchObject({ ok: false, problem: expect.stringMatching(/offset/) });
    expect(timingOf({ use_plan: true }, plan, now)).toMatchObject({ ok: false, problem: expect.stringMatching(/time_zone/) });
    expect(timingOf({ use_plan: true, time_zone: "PST" }, plan, now)).toMatchObject({ ok: false, problem: expect.stringMatching(/IANA/) });
    expect(timingOf({ use_plan: true, time_zone: "America/New_York" }, undefined, now)).toMatchObject({ ok: false, problem: expect.stringMatching(/no posting plan/) });
    expect(timingOf({ use_plan: true, time_zone: "America/New_York" }, plan, now)).toEqual({ ok: true, at: new Date("2030-07-15T13:00:00Z") });
    expect(timingOf({ now: true }, plan, now)).toEqual({ ok: true, at: new Date("2030-01-01T00:02:00Z") });
    expect(timingOf({ when: "2029-07-15T09:00:00Z" }, plan, now)).toMatchObject({ ok: false, problem: expect.stringMatching(/past/) });
  });
});

describe("schedule_cuts", () => {
  it("dry run shows what would go out and writes nothing", async () => {
    const ref = await seedReelCut(db, a, "Alpha", "final_review");
    const before = await stored(ref);
    const r = await call("schedule_cuts", { dry_run: true, rows: [{ cut_ref: ref, when: WHEN, time_zone: "America/Chicago", place: "reels", collaborators: ["@Friend"] }] });
    expect(r.out.results[0]).toMatchObject({
      ok: true, problems: [], title: "Alpha uploaded cut", caption: "Alpha uploaded caption", when: "2030-07-15T14:00:00.000Z", place: "reels",
      time_zone: "America/Chicago", collaborators: ["friend"], user_tags: [], instagram_account: "@alpha", cover: { frame_at: 1 },
    });
    expect(r.out.results[0].when_local).toContain("9:00 AM CDT");
    expect(world.approvals).toEqual([]);
    expect(await postCount()).toBe(1);
    expect(await stored(ref)).toEqual(before);
  });
  it("needs a place for a video, a cover, a caption and a connected account", async () => {
    const ref = await seedReelCut(db, a, "Alpha", "final_review");
    await change(ref, { coverAt: undefined, caption: "" });
    await db.update(schema.channelConnections).set({ status: "expired" }).where(eq(schema.channelConnections.brandId, a.brandId));
    const r = await call("schedule_cuts", { rows: [{ cut_ref: ref, when: WHEN }] });
    const problems = r.out.results[0].problems.join(" ");
    for (const part of [/pass place/, /no cover/, /no caption/, /no connected Instagram account/]) expect(problems).toMatch(part);
    expect(world.approvals).toEqual([]);
  });
  it("posts the burned opening text only, and says so when newer text was saved", async () => {
    const ref = await seedReelCut(db, a, "Alpha", "final_review");
    await change(ref, { hook: "New words", hookBurned: "Old words" });
    const r = await call("schedule_cuts", { rows: [{ cut_ref: ref, when: WHEN, place: "trial" }] });
    expect(r.out.results[0]).toMatchObject({ ok: true, post_id: expect.any(String) });
    expect(r.out.results[0].warnings[0]).toMatch(/not on the video/);
    expect(world.approvals[0].input).toMatchObject({ hook: "Old words", mode: "trial-manual" });
    expect((await stored(ref)).stage).toBe("scheduled");
  });
  it("uses the plan in the zone given", async () => {
    const ref = await seedReelCut(db, a, "Alpha", "final_review");
    await change(ref, { plan: { date: "2030-01-15", time: "09:00", mode: "story", collaborators: [] } });
    const r = await call("schedule_cuts", { rows: [{ cut_ref: ref, use_plan: true, time_zone: "America/New_York" }] });
    expect(r.out.results[0]).toMatchObject({ ok: true, when: "2030-01-15T14:00:00.000Z", place: "story", caption: "" });
    const [post] = await db.select().from(schema.posts).where(eq(schema.posts.id, r.out.results[0].post_id));
    expect(post.scheduledFor.toISOString()).toBe("2030-01-15T14:00:00.000Z");
  });
  it("takes rows one by one: a bad or failing one does not stop the rest, and nothing internal leaks", async () => {
    const first = await seedReelCut(db, a, "Alpha", "final_review");
    const broken = await another(first, "cut-2");
    const last = await another(first, "cut-3");
    const waiting = await another(first, "cut-4", { stage: "cut_review" });
    world.approveError[broken] = new Error("connect ECONNREFUSED 10.0.0.1:5432 secret-host");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const row = (cut_ref: string) => ({ cut_ref, when: WHEN, place: "grid" });
    const r = await call("schedule_cuts", { rows: [row(waiting), row(broken), row(first), row(first), row(last)] });
    expect(r.out.results.map((x: Out) => x.ok)).toEqual([false, false, true, false, true]);
    expect(r.out.results[0].problems[0]).toMatch(/not in Final review/);
    expect(r.out.results[1].problems).toEqual([ROW_FAILED]);
    expect(r.out.results[3].problems[0]).toMatch(/twice/);
    expect(JSON.stringify(r.out)).not.toContain("secret-host");
    expect(log).toHaveBeenCalled();
    expect(r.out.counts).toEqual({ scheduled: 2, refused: 3 });
    log.mockRestore();
  });
  it("takes 1 to 25 rows and is marked destructive and reaching outside", async () => {
    const tool = postingTools.find((t) => t.name === "schedule_cuts")!;
    const { z } = await import("zod");
    const rows = (n: number) => z.object(tool.input).safeParse({ brand: "x", rows: Array.from({ length: n }, () => ({ cut_ref: crypto.randomUUID(), now: true })) }).success;
    expect([rows(0), rows(25), rows(26)]).toEqual([false, true, false]);
    expect(tool).toMatchObject({ destructive: true, openWorld: true });
    expect(tool.description).toMatch(/dry_run: true first/);
  });
});

describe("unschedule_cut", () => {
  it("takes a scheduled cut back to Final review, and says plainly when it is not scheduled", async () => {
    const ref = await seedReelCut(db, a, "Alpha", "final_review");
    expect((await call("unschedule_cut", { cut_ref: ref })).error).toBe("This cut is not scheduled.");
    await call("schedule_cuts", { rows: [{ cut_ref: ref, when: WHEN, place: "grid" }] });
    expect((await call("unschedule_cut", { cut_ref: ref })).out).toMatchObject({ stage: "final_review" });
    expect((await stored(ref)).postId).toBeUndefined();
  });
});
