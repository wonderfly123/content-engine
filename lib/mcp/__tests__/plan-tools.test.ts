/**
 * The posting-plan tools (lib/mcp/tools/plan.ts): how they are declared, how a row becomes a plan, and what the two
 * handlers do with the brand's Final review cuts. The database and the cut store are replaced by an in-memory list.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const world = vi.hoisted(() => ({ rows: [] as Array<Record<string, any>>, saved: [] as Array<{ ref: string; plan: unknown }> }));
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/db", async () => {
  const chain = { from: () => chain, where: () => chain, orderBy: async () => world.rows };
  return { db: { select: () => chain }, schema: await import("@/lib/db/schema") };
});
vi.mock("@/lib/reels/stores/cloud", async () => ({
  postStates: async () => new Map(),
  effectiveStage: (c: { stage: string }) => c.stage,
  updateUploadedCut: async (_scope: unknown, ref: string, change: (c: Record<string, any>) => void) => {
    const row = world.rows.find((r) => r.id === ref);
    if (!row) throw new Error("cut not found");
    const cut = structuredClone(row.cut);
    change(cut);
    row.cut = cut;
    world.saved.push({ ref, plan: cut.plan ?? null });
    return { ref, plan: cut.plan };
  },
}));

import type { ToolContext } from "../run-tool";
import { allTools } from "../tools";
import { blockersOf, fillPlanTool, NEXT, planFromInput, planTools, setCutPlans } from "../tools/plan";
import { listCutsTool } from "../tools/reels";
import { placeOf, PLACE_MODE, shownPlan } from "@/lib/reels/plan-place";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const ctx = { user: { userId: "u" }, workspaceId: "w", role: "editor", level: "write", brand: { id: "b", slug: "brand", name: "Brand", workspaceId: "w", role: "editor" } } as unknown as ToolContext;
const row = (id: string, cut: Record<string, unknown> = {}) => ({ id, cut: { title: `Cut ${id.slice(0, 1)}`, stage: "final_review", kind: "video", caption: "Caption", coverAt: 1, ...cut } });
const run = (tool: { handler: (a: never, c: ToolContext) => Promise<unknown> }, args: Record<string, unknown>) => tool.handler(args as never, ctx) as Promise<Record<string, any>>;

beforeEach(() => {
  world.rows = [row(A), row(B), row(C, { kind: "carousel" })];
  world.saved = [];
});

describe("declaration", () => {
  it("both tools are brand-scoped editor writes behind the reels switch, registered once", () => {
    expect(planTools.map((t) => [t.name, t.feature, t.mode, t.minRole, t.brandScoped])).toEqual([
      ["set_cut_plans", "reels", "write", "editor", true],
      ["fill_plan", "reels", "write", "editor", true],
    ]);
    for (const t of planTools) expect(allTools.filter((x) => x.name === t.name)).toHaveLength(1);
  });
  it("says plainly that nothing is scheduled, and list_cuts points at the tools", () => {
    for (const t of planTools) expect(t.description).toMatch(/never schedules or publishes/);
    expect(listCutsTool.description).toMatch(/set_cut_plans or fill_plan/);
  });
  it("takes 1 to 100 rows of uuid refs, and trial_per_day up to 3", () => {
    const input = z.object(setCutPlans.input);
    expect(input.safeParse({ brand: "x", rows: [] }).success).toBe(false);
    expect(input.safeParse({ brand: "x", rows: Array.from({ length: 101 }, () => ({ cut_ref: A, clear: true })) }).success).toBe(false);
    expect(input.safeParse({ brand: "x", rows: [{ cut_ref: "nope", clear: true }] }).success).toBe(false);
    expect(input.safeParse({ brand: "x", rows: [{ cut_ref: A, date: "2026-12-21", time: "11:00", place: "trial-auto" }] }).success).toBe(true);
    expect(input.safeParse({ brand: "x", rows: [{ cut_ref: A, date: "2026-12-21", time: "11:00", place: "nowhere" }] }).success).toBe(false);
    const fill = z.object(fillPlanTool.input);
    expect(fill.safeParse({ brand: "x", start_date: "2026-12-21", feed_per_day: 4 }).success).toBe(false);
    expect(fill.safeParse({ brand: "x", start_date: "2026-12-21", trial_per_day: 3 }).success).toBe(true);
  });
});

describe("pure parts", () => {
  it("maps the places to placements and back", () => {
    expect(PLACE_MODE).toEqual({ grid: "normal", reels: "reels-only", trial: "trial-manual", "trial-auto": "trial-auto", story: "story" });
    for (const p of Object.keys(PLACE_MODE) as Array<keyof typeof PLACE_MODE>) expect(placeOf(PLACE_MODE[p])).toBe(p);
  });
  it("builds a plan from a row with the app's own rules", () => {
    expect(planFromInput({ cut_ref: A, date: "2026-12-21", time: "11:00", place: "reels", collaborators: ["a"] }, "video")).toEqual({ ok: true, plan: { date: "2026-12-21", time: "11:00", mode: "reels-only", collaborators: ["a"] } });
    expect(planFromInput({ cut_ref: A, date: "2026-12-21", time: "11:00", place: "trial", collaborators: ["a"] }, "video")).toMatchObject({ ok: false });
    expect(planFromInput({ cut_ref: A, date: "2026-12-21", time: "11:00", place: "reels" }, "carousel")).toMatchObject({ ok: false, problem: expect.stringMatching(/grid/) });
    expect(planFromInput({ cut_ref: A, date: "2026-02-30", time: "11:00", place: "grid" }, "video")).toMatchObject({ ok: false });
    expect(planFromInput({ cut_ref: A }, "video")).toMatchObject({ ok: false, problem: expect.stringMatching(/clear/) });
  });
  it("lists what Schedule all would skip a cut for", () => {
    const cut = { ref: A, title: "t", kind: "video" as const, caption: "", coverAt: undefined, stage: "final_review" as const, plan: { date: "2026-12-21", time: "11:00", mode: "reels-only" as const, collaborators: [] } };
    expect(blockersOf(cut, new Date("2026-12-18T12:00:00"))).toEqual(["No caption", "Needs a cover"]);
    expect(blockersOf({ ...cut, caption: "x", coverAt: 2 }, new Date("2026-12-22T12:00:00"))).toEqual(["Date is in the past"]);
    expect(shownPlan({ date: "2026-12-21", time: "11:00", mode: "trial-auto", collaborators: [], userTags: ["t"] })).toEqual({ date: "2026-12-21", time: "11:00", place: "trial-auto", collaborators: [], user_tags: ["t"] });
  });
});

describe("set_cut_plans", () => {
  it("saves good rows and reports bad ones without stopping", async () => {
    world.rows.push(row("44444444-4444-4444-8444-444444444444", { stage: "scheduled" }));
    const r = await run(setCutPlans, {
      rows: [
        { cut_ref: A, date: "2027-12-21", time: "11:00", place: "reels" },
        { cut_ref: B, date: "2027-12-21", time: "99:00", place: "grid" },
        { cut_ref: "55555555-5555-4555-8555-555555555555", date: "2027-12-21", time: "11:00", place: "grid" },
        { cut_ref: A, date: "2027-12-22", time: "11:00", place: "grid" },
        { cut_ref: "44444444-4444-4444-8444-444444444444", date: "2027-12-21", time: "11:00", place: "grid" },
        { cut_ref: C, date: "2027-12-23", time: "09:00", place: "grid" },
      ],
    });
    expect(r.counts).toEqual({ saved: 2, failed: 4 });
    expect(r.results.map((x: any) => x.ok)).toEqual([true, false, false, false, false, true]);
    expect(r.results[0]).toMatchObject({ title: "Cut 1", plan: { date: "2027-12-21", time: "11:00", place: "reels" }, blockers: [] });
    expect(r.results[1].problem).toMatch(/time/);
    expect(r.results[2].problem).toMatch(/not in Final review/);
    expect(r.results[3].problem).toMatch(/twice/);
    expect(r.results[4].problem).toMatch(/not in Final review/);
    expect(world.saved.map((s) => s.ref)).toEqual([A, C]);
    expect(r.next).toBe(NEXT);
  });
  it("clears a plan", async () => {
    world.rows[0]!.cut.plan = { date: "2027-12-21", time: "11:00", mode: "reels-only", collaborators: [] };
    const r = await run(setCutPlans, { rows: [{ cut_ref: A, clear: true }] });
    expect(r.results[0]).toMatchObject({ ok: true, plan: null });
    expect(world.rows[0]!.cut.plan).toBeUndefined();
  });
  it("names the blockers a planned cut has", async () => {
    world.rows[0]!.cut.caption = "";
    const r = await run(setCutPlans, { rows: [{ cut_ref: A, date: "2027-12-21", time: "11:00", place: "grid" }] });
    expect(r.results[0].blockers).toEqual(["No caption"]);
  });
});

describe("fill_plan", () => {
  it("lays the unplanned cuts over the calendar and saves them", async () => {
    world.rows[1]!.cut.plan = { date: "2027-12-21", time: "11:00", mode: "reels-only", collaborators: [] };
    const r = await run(fillPlanTool, { start_date: "2027-12-21", feed_per_day: 1 });
    expect(r.placed.map((p: any) => [p.cut_ref, p.date, p.place, p.saved])).toEqual([[A, "2027-12-22", "reels", true], [C, "2027-12-23", "grid", true]]);
    expect(r.counts).toMatchObject({ placed: 2, saved: 2, failed: 0, left_out: 0, first_day: "2027-12-22", last_day: "2027-12-23" });
    expect(world.saved).toHaveLength(2);
    expect(r.next).toBe(NEXT);
  });
  it("changes nothing on a dry run", async () => {
    const r = await run(fillPlanTool, { start_date: "2027-12-21", dry_run: true });
    expect(r.dry_run).toBe(true);
    expect(r.placed).toHaveLength(3);
    expect(world.saved).toEqual([]);
    expect(r.next).toMatch(/Nothing was saved/);
  });
  it("takes only the cuts named, in that order, and says why others are left out", async () => {
    world.rows[1]!.cut.plan = { date: "2027-12-21", time: "11:00", mode: "reels-only", collaborators: [] };
    const r = await run(fillPlanTool, { start_date: "2027-12-25", cut_refs: [C, B, "66666666-6666-4666-8666-666666666666", A] });
    expect(r.placed.map((p: any) => p.cut_ref)).toEqual([C, A]);
    expect(r.left_out.map((l: any) => [l.cut_ref, l.reason])).toEqual([
      [B, expect.stringMatching(/already has a plan/)],
      ["66666666-6666-4666-8666-666666666666", expect.stringMatching(/not in Final review/)],
    ]);
  });
  it("refuses a bad start date in a sentence", async () => {
    await expect(run(fillPlanTool, { start_date: "soon" })).rejects.toThrow(/start date/i);
  });
});
