/**
 * People mentioned on a Story, end to end: chosen in Final review, kept across a change of place, a plan, scheduling and
 * unscheduling, and sent to Instagram by the publish step. Also the connector's schedule_cuts. In-memory database.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedReelCut, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  delete process.env.CF_RENDER_URL;
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
vi.mock("@/lib/mcp/first-use", () => ({ recordConnectorUse: async () => {}, hasUsedConnector: async () => false }));
const r2 = vi.hoisted(() => ({ presignGet: (key: string) => `https://r2.test/get/${key}` }));
vi.mock("@/lib/storage/r2", async () => {
  const actual = await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2");
  return { ...actual, ...r2, resolveStorageUrl: (url: string) => url.replace("r2://", "https://r2.test/get/") };
});

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { publishDuePosts } from "@/lib/pipelines/publish";
import { MetaPublisher } from "@/lib/publishing/meta";
import { defaultMcpAccess } from "@/lib/mcp/access";
import { registerTools } from "@/lib/mcp/registry";
import { postingTools } from "@/lib/mcp/tools/posting";
import { newPlan } from "@/lib/reels/plan-layout";
import { scheduleBody, type ScheduleCut } from "@/lib/reels/plan-schedule";
import { tagsLabel } from "@/lib/reels/placement";
import { unscheduleUploadedCut } from "@/lib/reels/schedule-cloud";
import { approveCut } from "@/lib/reels/schedule-row";
import { acceptCut, patchCut } from "@/lib/reels/stores/review";
import type { SlideFile } from "@/lib/reels/stores/types";

let db: TestDb;
let a: Seeded;
let ref: string;
const scope = () => ({ workspaceId: a.workspaceId, brandId: a.brandId, slug: a.slug });
const LATER = new Date(Date.now() + 3 * 60 * 60 * 1000);
const stored = async () => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref)))[0].cut;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  ref = await seedReelCut(db, a, "Alpha");
  await acceptCut(scope(), ref, { keep: null, voice: false, hook: "", placement: null, audio: null }, false);
});

async function makePhotoStory() {
  const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, ref));
  const slides: SlideFile[] = [{ file: "slide-01.jpg", key: "ws/w/p/slide-01.jpg", sizeBytes: 1000, mediaId: null, width: 1080, height: 1920 }];
  const cut = { ...row.cut, seconds: 0, kind: "image" as const, slides, postFrame: { width: 1080, height: 1920 } };
  await db.update(schema.reelCuts).set({ cut }).where(eq(schema.reelCuts.id, ref));
}

/** Runs the publish step once the post is due, and returns the container bodies sent to Instagram. */
async function publishNow(): Promise<URLSearchParams[]> {
  const bodies: URLSearchParams[] = [];
  const publisher = new MetaPublisher({
    channel: "instagram", appId: "a", appSecret: "b", redirectUri: "c",
    loadConnection: async () => ({ brand_id: a.brandId, channel: "instagram", external_account_id: "ig-1", access_token: "tok", status: "connected", meta_json: { igBusinessId: "ig-1" } }),
    httpClient: async (_url, init) => {
      bodies.push(init?.body as URLSearchParams);
      return new Response(JSON.stringify({ id: "container" }), { status: 200 });
    },
  });
  await publishDuePosts({ getPublisherFor: () => publisher, now: () => new Date("2040-01-01T00:00:00Z") });
  return bodies;
}

async function tool(row: Record<string, unknown>, dry: boolean): Promise<Record<string, any>> {
  const runs = new Map<string, (a: unknown) => Promise<{ content: Array<{ text: string }> }>>();
  registerTools({ registerTool: (n: string, _c: never, run: never) => void runs.set(n, run) } as unknown as McpServer, postingTools, {
    requireUser: async () => a.user,
    requireWorkspace: async () => ({ workspaceId: a.workspaceId, role: "brand_admin" }),
    requireBrand: async () => ({ id: a.brandId, slug: a.slug, name: "Alpha brand", workspaceId: a.workspaceId, role: "brand_admin" }),
    getMcpAccess: async () => ({ ...defaultMcpAccess(), posting: "write" }),
  });
  const res = await runs.get("schedule_cuts")!({ brand: a.slug, dry_run: dry, rows: [{ cut_ref: ref, when: "2030-07-15T09:00:00-05:00", ...row }] });
  return JSON.parse(res.content[0].text).results[0];
}

describe.each(["video", "photo"] as const)("mentions on a %s Story", (kind) => {
  beforeEach(async () => {
    if (kind === "photo") await makePhotoStory();
  });

  it("survive place changes, a plan, schedule, unschedule and publish", async () => {
    const save = (mode: "normal" | "story", userTags?: string[]) =>
      patchCut(scope(), ref, { action: "save_choices", caption: "c", mode, coverAt: 1, ...(userTags ? { userTags } : {}) }, false);
    await save("story", ["@Friend"]);
    if (kind === "video") {
      await save("normal");
      expect((await stored()).userTags).toEqual(["friend"]);
      await save("story");
    }
    expect((await stored()).userTags).toEqual(["friend"]);

    const row = await stored();
    const cut = { ...row, ref, kind: row.kind ?? "video", ...(kind === "photo" ? { slideSize: { width: 1080, height: 1920 } } : {}) };
    const made = newPlan(cut, "2030-07-15", "feed");
    if (!made.ok) throw new Error(made.problem);
    const plan = { ...made.plan, mode: "story" as const, collaborators: [] };
    expect(plan.userTags).toEqual(["friend"]);
    await patchCut(scope(), ref, { action: "set_plan", plan }, false);

    const body = scheduleBody({ ...cut, plan } as unknown as ScheduleCut) as { userTags?: string[]; hook?: string };
    expect(body.userTags).toEqual(["friend"]);
    const schedule = () => approveCut(scope(), ref, { caption: "", when: LATER, mode: "story", userTags: body.userTags, hook: body.hook }, false);
    const first = await schedule();
    expect(first.cut).toMatchObject({ stage: "scheduled", placement: "story", userTags: ["friend"] });
    expect(tagsLabel(first.cut)).toBe("Mentions @friend");

    const back = await unscheduleUploadedCut(scope(), ref);
    expect(back).toMatchObject({ stage: "final_review", userTags: ["friend"] });
    await schedule();

    const [sent] = await publishNow();
    expect(sent.get("media_type")).toBe("STORIES");
    expect(sent.get("user_tags")).toBe('[{"username":"friend"}]');
    expect(sent.has("collaborators")).toBe(false);
  });

  it("schedule_cuts shows who will be mentioned, then sends them; collaborators and bad names are refused", async () => {
    const place = kind === "video" ? { place: "story" } : {};
    expect((await tool({ ...place, collaborators: ["friend"] }, true)).ok).toBe(false);
    expect((await tool({ ...place, user_tags: ["bad name"] }, true)).problems[0]).toMatch(/not an Instagram username/);
    expect(await tool({ ...place, user_tags: ["@Friend"] }, true)).toMatchObject({ ok: true, user_tags: ["friend"], collaborators: [] });
    expect((await stored()).stage).toBe("final_review");
    expect(await tool({ ...place, user_tags: ["@Friend"] }, false)).toMatchObject({ ok: true, post_id: expect.any(String) });
    const [sent] = await publishNow();
    expect(sent.get("user_tags")).toBe('[{"username":"friend"}]');
  });
});
