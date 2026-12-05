/**
 * search_music and get_music_download: who may call them, which workspace's key they use, the daily
 * share per person (including two calls at the last slot), and that no key or link leaks into an
 * error. In-memory database for the usage count; Epidemic Sound is a fake.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));

import { EpidemicError } from "@/lib/music/epidemic-client";
import { defaultMcpAccess } from "../access";
import { runTool, type McpDeps } from "../run-tool";
import { createMusicTools, KEY_FAILING, NOT_CONNECTED, type MusicDeps } from "../tools/music";
import { limitMessage, refundUsage, takeUsage, USAGE_LIMITS, USAGE_WINDOW_MS } from "../usage";

const REC_ID = "bc654f2f-4b61-4278-8f98-2cfb5c3aad7b";
const TRACK = { id: REC_ID, title: "Summer Knot (Instrumental)", artist: "American Legion", bpm: 105, seconds: 192.5, tags: ["hopeful"] };
const LINK = "https://audiocdn.epidemicsound.com/audiofiles/mp3/x.mp3?signature=s3cret";
const KEY_A = "es-key-ALPHA-123";
const KEY_B = "es-key-BETA-456";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let keys: Record<string, { secret: string; failing: boolean } | null>;
let clientKeys: string[];
let client: { search: ReturnType<typeof vi.fn>; lookup: ReturnType<typeof vi.fn>; downloadUrl: ReturnType<typeof vi.fn> };

const musicDeps = (): MusicDeps => ({
  keyFor: async (ws) => keys[ws] ?? null,
  clientFor: (key) => {
    clientKeys.push(key);
    return client as never;
  },
  take: takeUsage,
  refund: refundUsage,
});

const [searchMusic, getMusicDownload] = createMusicTools(
  new Proxy({} as MusicDeps, { get: (_t, prop) => musicDeps()[prop as keyof MusicDeps] }),
);

const mcpDeps = (s: Seeded): McpDeps => ({
  requireUser: async () => s.user,
  requireWorkspace: async () => ({ workspaceId: s.workspaceId, role: "organization_admin" }),
  requireBrand: async () => ({ id: s.brandId, slug: s.slug, name: "x", workspaceId: s.workspaceId, role: "organization_admin" }),
  getMcpAccess: async () => defaultMcpAccess(),
});
const call = (tool: typeof searchMusic, s: Seeded, args: Record<string, unknown>) =>
  runTool({ name: tool.name, feature: tool.feature, mode: tool.mode, brandScoped: tool.brandScoped }, { brand: s.slug, ...args }, tool.handler as never, mcpDeps(s));
const usageRows = (s: Seeded, kind?: string) =>
  db.select().from(schema.connectorUsage).where(eq(schema.connectorUsage.workspaceId, s.workspaceId)).then((r) => r.filter((x) => !kind || x.kind === kind));
const fill = async (s: Seeded, kind: string, n: number, at = new Date()) => {
  await db.insert(schema.connectorUsage).values(Array.from({ length: n }, () => ({ workspaceId: s.workspaceId, userId: s.user.userId, kind, createdAt: at })));
};

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  keys = { [a.workspaceId]: { secret: KEY_A, failing: false }, [b.workspaceId]: { secret: KEY_B, failing: false } };
  clientKeys = [];
  client = { search: vi.fn(async () => [TRACK, { ...TRACK, id: "11111111-1111-4111-8111-111111111111", seconds: null }]), lookup: vi.fn(async () => TRACK), downloadUrl: vi.fn(async () => LINK) };
});

describe("policy", () => {
  it("both tools are brand-scoped reads behind the reels switch", () => {
    for (const t of [searchMusic, getMusicDownload]) expect([t.feature, t.mode, t.brandScoped]).toEqual(["reels", "read", true]);
    expect(searchMusic.name).toBe("search_music");
    expect(getMusicDownload.name).toBe("get_music_download");
  });
  it("search_music checks its arguments", () => {
    const input = { ...searchMusic.input };
    const term = input.term as import("zod").ZodTypeAny;
    expect(term.safeParse("a").success).toBe(false);
    expect(term.safeParse("a".repeat(121)).success).toBe(false);
    expect(term.safeParse("warm acoustic").success).toBe(true);
    expect((input.vocals as import("zod").ZodTypeAny).parse(undefined)).toBe(false);
    expect((getMusicDownload.input.recording_id as import("zod").ZodTypeAny).safeParse("nope").success).toBe(false);
  });
});

describe("search_music", () => {
  it("answers with the tracks that have a length and the searches left today", async () => {
    const r = await call(searchMusic, a, { term: "warm acoustic", bpm_min: 90, vocals: false });
    expect(r.isError).toBeUndefined();
    expect(JSON.parse(r.content[0]!.text)).toEqual({ tracks: [TRACK], searchesLeftToday: USAGE_LIMITS.music_search - 1 });
    expect(client.search).toHaveBeenCalledWith("warm acoustic", { bpmMin: 90, bpmMax: undefined, vocals: false });
    expect((await usageRows(a, "music_search")).length).toBe(1);
  });

  it("uses the key of the brand's own workspace, never another's", async () => {
    await call(searchMusic, a, { term: "calm piano" });
    await call(searchMusic, b, { term: "calm piano" });
    expect(clientKeys).toEqual([KEY_A, KEY_B]);
    // Alpha's caller with only Beta holding a key gets a refusal, not Beta's key.
    keys[a.workspaceId] = null;
    clientKeys = [];
    const r = await call(searchMusic, a, { term: "calm piano" });
    expect(r).toMatchObject({ isError: true });
    expect(clientKeys).toEqual([]);
  });

  it("refuses plainly when Epidemic Sound is not connected, and uses up nothing", async () => {
    keys[a.workspaceId] = null;
    const r = await call(searchMusic, a, { term: "calm piano" });
    expect(r).toEqual({ content: [{ type: "text", text: NOT_CONNECTED }], isError: true });
    expect(NOT_CONNECTED).toBe("Epidemic Sound is not connected for this organization. An organization admin can connect it in Settings → Integrations; use the brand's saved music for now.");
    expect(await usageRows(a)).toHaveLength(0);
    expect(client.search).not.toHaveBeenCalled();
  });

  it("refuses when the key was marked bad", async () => {
    keys[a.workspaceId] = { secret: KEY_A, failing: true };
    expect(await call(searchMusic, a, { term: "calm piano" })).toEqual({ content: [{ type: "text", text: KEY_FAILING }], isError: true });
    expect(client.search).not.toHaveBeenCalled();
  });

  it("over the limit: a plain sentence about when to try again, and Epidemic Sound is not asked", async () => {
    const first = new Date(Date.now() - 23 * 60 * 60 * 1000); // oldest use, 23 hours ago: frees up in about an hour
    await fill(a, "music_search", 1, first);
    await fill(a, "music_search", USAGE_LIMITS.music_search - 1);
    const r = await call(searchMusic, a, { term: "calm piano" });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/^You have used your 40 searches for the last 24 hours\. Try again in (about an hour|\d+ minutes?)/);
    expect(client.search).not.toHaveBeenCalled();
    expect(await usageRows(a, "music_search")).toHaveLength(USAGE_LIMITS.music_search);
  });

  it("uses older than a day do not count, and another person's uses are not mine", async () => {
    await fill(a, "music_search", USAGE_LIMITS.music_search, new Date(Date.now() - USAGE_WINDOW_MS - 60_000));
    expect((await call(searchMusic, a, { term: "calm piano" })).isError).toBeUndefined();
    await db.insert(schema.connectorUsage).values(Array.from({ length: 40 }, () => ({ workspaceId: a.workspaceId, userId: "00000000-0000-4000-8000-0000000000ff", kind: "music_search" })));
    expect((await call(searchMusic, a, { term: "calm piano" })).isError).toBeUndefined();
  });

  it("searches and downloads are counted apart", async () => {
    await fill(a, "music_search", USAGE_LIMITS.music_search);
    expect((await call(getMusicDownload, a, { recording_id: REC_ID })).isError).toBeUndefined();
  });

  it("a failed search hands its slot back and says why, without the key or a link", async () => {
    client.search.mockRejectedValueOnce(new EpidemicError("Epidemic Sound rejected the workspace's key.", "rejected"));
    const r = await call(searchMusic, a, { term: "calm piano" });
    expect(r).toEqual({ content: [{ type: "text", text: "Epidemic Sound rejected the workspace's key." }], isError: true });
    expect(await usageRows(a)).toHaveLength(0);
  });

  it("an unexpected failure is a generic tool error that does not hold the key", async () => {
    client.search.mockRejectedValueOnce(new Error(`socket closed for Bearer ${KEY_A} at ${LINK}`));
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const r = await call(searchMusic, a, { term: "calm piano" });
    spy.mockRestore();
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toBe("Something went wrong running that tool. Try again in a moment.");
    expect(await usageRows(a)).toHaveLength(0);
  });
});

describe("get_music_download", () => {
  it("gives the file, the link, the track's details and the exact curl line", async () => {
    const r = await call(getMusicDownload, a, { recording_id: REC_ID.toUpperCase() });
    const out = JSON.parse(r.content[0]!.text);
    expect(out).toMatchObject({
      file: "es-summer-knot-instrumental-bc654f2f.mp3",
      downloadUrl: LINK,
      title: TRACK.title,
      artist: TRACK.artist,
      bpm: 105,
      seconds: 192.5,
      recordingId: REC_ID,
      save: `curl -fsSL -o "music/es-summer-knot-instrumental-bc654f2f.mp3" "${LINK}"`,
      downloadsLeftToday: USAGE_LIMITS.music_download - 1,
    });
    expect(out.expiresNote).toMatch(/short time/);
    expect(client.lookup).toHaveBeenCalledWith(REC_ID);
    expect(clientKeys).toEqual([KEY_A]);
    expect(r.content[0]!.text).not.toContain(KEY_A);
  });

  it("says when the catalogue has no such track, and gives the slot back", async () => {
    client.lookup.mockResolvedValueOnce(null);
    const r = await call(getMusicDownload, a, { recording_id: REC_ID });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain("no track with that id");
    expect(client.downloadUrl).not.toHaveBeenCalled();
    expect(await usageRows(a)).toHaveLength(0);
  });

  it("refuses when not connected or over the 12 downloads", async () => {
    await fill(a, "music_download", USAGE_LIMITS.music_download);
    const over = await call(getMusicDownload, a, { recording_id: REC_ID });
    expect(over.content[0]!.text).toMatch(/^You have used your 12 music downloads for the last 24 hours\. Try again in /);
    expect(client.downloadUrl).not.toHaveBeenCalled();
    keys[a.workspaceId] = null;
    expect((await call(getMusicDownload, a, { recording_id: REC_ID })).content[0]!.text).toBe(NOT_CONNECTED);
  });

  it("an error from the download never carries the link or the key", async () => {
    client.downloadUrl.mockRejectedValueOnce(new EpidemicError("Epidemic Sound gave no download for that track."));
    const r = await call(getMusicDownload, a, { recording_id: REC_ID });
    const text = r.content[0]!.text;
    expect(text).toBe("Epidemic Sound gave no download for that track.");
    for (const secret of [KEY_A, KEY_B, "s3cret", "http"]) expect(text).not.toContain(secret);
  });
});

describe("the usage counter", () => {
  it("two calls at the last slot: one gets it, the other is told to wait", async () => {
    await fill(a, "music_download", USAGE_LIMITS.music_download - 1);
    const who = { workspaceId: a.workspaceId, userId: a.user.userId, kind: "music_download" as const };
    const results = await Promise.all([takeUsage(who), takeUsage(who)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok)).toHaveLength(1);
    expect(await usageRows(a, "music_download")).toHaveLength(USAGE_LIMITS.music_download);
  });

  it("many calls at once never pass the limit", async () => {
    const who = { workspaceId: a.workspaceId, userId: a.user.userId, kind: "music_download" as const };
    const results = await Promise.all(Array.from({ length: 20 }, () => takeUsage(who)));
    expect(results.filter((r) => r.ok)).toHaveLength(USAGE_LIMITS.music_download);
  });

  it("counts down what is left and says when the first slot frees up", async () => {
    const who = { workspaceId: a.workspaceId, userId: a.user.userId, kind: "music_download" as const };
    const now = new Date("2026-12-02T12:00:00Z");
    const first = await takeUsage(who, now);
    expect(first).toMatchObject({ ok: true, left: 11 });
    for (let i = 0; i < 11; i++) await takeUsage(who, new Date(now.getTime() + (i + 1) * 60_000));
    const full = await takeUsage(who, new Date(now.getTime() + 3_600_000));
    expect(full).toEqual({ ok: false, limit: 12, retryAt: new Date(now.getTime() + USAGE_WINDOW_MS) });
    expect(limitMessage("music downloads", 12, new Date(now.getTime() + USAGE_WINDOW_MS), new Date(now.getTime() + 3_600_000))).toBe(
      "You have used your 12 music downloads for the last 24 hours. Try again in 23 hours, or use the brand's saved music.",
    );
  });
});
