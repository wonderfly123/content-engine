/**
 * The opening text and captions an upload sends as settings with its clip list (lib/reels/upload-text.ts, finish and
 * start in lib/reels/uploads.ts), and how list_cuts reports them back. In-memory database; R2 and the render container
 * are mocked.
 */
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedRestrictedStaff, seedWorkspace, tableNames, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  process.env.APP_URL = "https://app.nekter.test";
  process.env.CF_RENDER_URL = "https://render.test";
  process.env.CF_RENDER_SECRET = "render-secret";
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});
vi.mock("@/lib/auth/session", () => ({ getAccess: async () => null }));
const r2 = vi.hoisted(() => ({
  presignPut: vi.fn((key: string, expires?: number) => `https://r2.test/put/${key}?exp=${expires}`),
  presignGet: vi.fn((key: string, expires?: number) => `https://r2.test/get/${key}?exp=${expires}`),
  headObject: vi.fn(async (): Promise<{ size: number; contentType: string; etag: string } | null> => ({ size: 5000, contentType: "video/mp4", etag: '"e"' })),
}));
vi.mock("@/lib/storage/r2", async () => ({ ...(await vi.importActual<typeof import("@/lib/storage/r2")>("@/lib/storage/r2")), ...r2 }));
vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 202 })));

import type { BrandAccess } from "@/lib/editor/external-cut";
import type { ToolContext } from "@/lib/mcp/run-tool";
import { finishCutUpload, listCutsTool, startCutUpload } from "@/lib/mcp/tools/reels";
import { finishUpload, startUpload, type StartUploadInput } from "@/lib/reels/uploads";

let db: TestDb;
let a: Seeded;
let b: Seeded;
let clip: string;
let other: string;
const accessOf = (s: Seeded): BrandAccess => ({ workspaceId: s.workspaceId, brandId: s.brandId, userId: s.user.userId });
const ctxOf = (s: Seeded): ToolContext => ({ user: s.user, workspaceId: s.workspaceId, role: "organization_admin", level: "write", brand: { id: s.brandId, slug: s.slug, name: "x", workspaceId: s.workspaceId, role: "organization_admin" } });
const details = (over: Partial<StartUploadInput> = {}): StartUploadInput => ({ title: "Talk", seconds: 6, sizeBytes: 5000, mode: "music", job: "talk", cutId: "cut-a", hookOptions: ["Day one"], ...over });
const rowOf = async (id: string) => (await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id)))[0];
async function libraryVideo(s: { workspaceId: string }, brandId: string): Promise<string> {
  const id = crypto.randomUUID();
  await db.insert(schema.assets).values({ id, brandId, kind: "video", label: "Talking", storageUrl: `r2://ws/${s.workspaceId}/library/${id}-a.mov`, durationSec: 20 });
  return id;
}
/** Jordan talking (clip, source 2 to 5) then a cutaway (other). */
const shots = () => [{ asset_id: clip, in: 2, dur: 3, speed: 1 }, { asset_id: other, in: 0, dur: 3, speed: 1 }];
const lines = () => [{ asset_id: clip, from: 2.2, to: 3.4, text: "We poured it" }, { asset_id: clip, from: 3.6, to: 4.8, text: "in one day" }];
const started = async (over: Partial<StartUploadInput> = {}) => (await startUpload(accessOf(a), details(over))).cutRef;
const refusal = (p: Promise<unknown>) => p.then(() => "no refusal", (e: Error) => e.message);

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const names = (await tableNames(db)).map((n) => `"${n}"`).join(", ");
  await db.execute(sql.raw(`truncate table ${names} cascade`));
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  b = await seedWorkspace(db, "Beta", "00000000-0000-4000-8000-00000000000b");
  clip = await libraryVideo(a, a.brandId);
  other = await libraryVideo(a, a.brandId);
  vi.clearAllMocks();
});

describe("finish_cut_upload with captions", () => {
  it("stores the lines tied to the asset's own seconds, on, with the style given (defaults for the rest)", async () => {
    const ref = await started();
    await finishCutUpload.handler({ cut_ref: ref, clips: shots(), captions: lines(), captions_style: { y: 80, color: "white" } }, ctxOf(a));
    const { cut } = await rowOf(ref);
    expect(cut.captions).toEqual({
      lines: [{ assetId: clip, from: 2.2, to: 3.4, text: "We poured it" }, { assetId: clip, from: 3.6, to: 4.8, text: "in one day" }],
      on: true,
      style: { y: 80, size: 6, color: "white", width: 88 },
    });
    // Nothing is burned in: the video has none, so the first Accept renders them.
    expect(cut.clips!.burnedCaptions).toBeUndefined();
  });

  it("refuses a caption on an asset no clip uses, or another brand's or workspace's asset, with the same plain sentence, and stores nothing", async () => {
    const partner = await seedRestrictedStaff(db, a, "00000000-0000-4000-8000-0000000000cc");
    const otherBrand = await libraryVideo(a, partner.allowedBrandId);
    const otherWorkspace = await libraryVideo(b, b.brandId);
    const unused = await libraryVideo(a, a.brandId);
    const ref = await started();
    const messages: string[] = [];
    for (const id of [otherBrand, otherWorkspace, unused, crypto.randomUUID()]) {
      messages.push((await refusal(finishUpload(accessOf(a), ref, shots(), { captions: [{ asset_id: id, from: 0, to: 1, text: "x" }] }))).replace(id, "<id>"));
    }
    expect(new Set(messages).size).toBe(1);
    expect(messages[0]).toBe("Caption 1 names asset <id>, which no clip of this cut uses. A caption belongs to the clip it is spoken in.");
    expect((await rowOf(ref)).status).toBe("pending");
  });

  it("takes captions_style.width (30 to 95) and refuses anything else", async () => {
    const ref = await started();
    const bad = (captionsStyle: unknown) => refusal(finishUpload(accessOf(a), ref, shots(), { captions: lines(), captionsStyle }));
    expect(await bad({ width: 29 })).toMatch(/^captions_style.width is 30 to 95/);
    expect(await bad({ width: 100 })).toMatch(/^captions_style.width is 30 to 95/);
    expect(await bad({ width: "50" })).toBeTruthy();
    await finishCutUpload.handler({ cut_ref: ref, clips: shots(), captions: lines(), captions_style: { width: 45 } }, ctxOf(a));
    expect((await rowOf(ref)).cut.captions!.style).toEqual({ y: 70, size: 6, color: "yellow", width: 45 });
  });

  it("refuses bad ranges, empty or long words, line breaks, too many lines and a colour that is not in the palette", async () => {
    const ref = await started();
    const bad = (captions: unknown, captionsStyle?: unknown) => refusal(finishUpload(accessOf(a), ref, shots(), { captions, captionsStyle }));
    expect(await bad([{ asset_id: clip, from: 3, to: 3, text: "x" }])).toBe("Caption 1: to must be after from (both in seconds into the asset).");
    expect(await bad([{ asset_id: clip, from: 3, to: 2, text: "x" }])).toMatch(/^Caption 1: to must be after from/);
    expect(await bad([lines()[0], { asset_id: clip, from: -1, to: 2, text: "x" }])).toMatch(/^Caption 2: A caption's from must be 0 or more/);
    expect(await bad([{ asset_id: clip, from: 1, to: 2, text: "  " }])).toBe("Caption 1: text must be 1 to 200 characters.");
    expect(await bad([{ asset_id: clip, from: 1, to: 2, text: "x".repeat(201) }])).toBe("Caption 1: text must be 1 to 200 characters.");
    expect(await bad([{ asset_id: clip, from: 1, to: 2, text: "two\nlines" }])).toMatch(/no line breaks/);
    expect(await bad([{ asset_id: "not-an-id", from: 1, to: 2, text: "x" }])).toMatch(/^Caption 1: Each caption's asset_id must be/);
    expect(await bad(Array.from({ length: 201 }, () => lines()[0]))).toBe("captions can hold at most 200 lines.");
    expect(await bad([])).toMatch(/at least one line/);
    expect(await bad(lines(), { color: "#FFFFFF" })).toMatch(/^captions_style.color must be one of yellow, white, black/);
    expect(await bad(lines(), { y: 99 })).toMatch(/^captions_style.y is 5 to 95/);
    expect(await bad(lines(), { size: 20 })).toMatch(/^captions_style.size is 3 to 14/);
    expect(await bad(lines(), { x: 50 })).toMatch(/Unrecognized key|not valid/i);
    expect((await rowOf(ref)).status).toBe("pending");
  });

  it("refuses captions or a captions style without clips", async () => {
    const ref = await started();
    expect(await refusal(finishUpload(accessOf(a), ref, undefined, { captions: lines() }))).toMatch(/^The opening text \(hook\) and captions are sent as settings only with clips/);
    expect(await refusal(finishUpload(accessOf(a), ref, undefined, { captionsStyle: { y: 50 } }))).toMatch(/only with clips/);
    expect((await rowOf(ref)).status).toBe("pending");
  });
});

describe("the suggested opening text", () => {
  it("from start_cut_upload is the reviewer's starting choice, not burned, first in the options", async () => {
    const out = (await startCutUpload.handler({ title: "Talk", seconds: 6, size_bytes: 5000, mode: "music", job: "talk", cut_id: "cut-a", hook_options: ["Day one"], hook: "  Watch this\nslab  ", hook_seconds: 4, hook_pos: { x: 40, y: 30 }, hook_size: 10, hook_color: "white", hook_width: 60 }, ctxOf(a))) as { cut_ref: string };
    await finishUpload(accessOf(a), out.cut_ref, shots());
    expect((await rowOf(out.cut_ref)).cut).toMatchObject({ hook: "Watch this\nslab", hookBurned: "", hookSeconds: 4, hookPos: { x: 40, y: 30 }, hookSize: 10, hookColor: "white", hookWidth: 60, hookOptions: ["Watch this\nslab", "Day one"] });
  });

  it("from finish_cut_upload wins over start's; its seconds are capped to the cut; an option already there is not repeated", async () => {
    const ref = await started({ hook: { hook: "From start", hook_size: 12 } });
    await finishCutUpload.handler({ cut_ref: ref, clips: shots(), hook: "Day one", hook_seconds: 10 }, ctxOf(a));
    const { cut } = await rowOf(ref);
    expect(cut).toMatchObject({ hook: "Day one", hookSeconds: 6, hookOptions: ["Day one"] });
    expect(cut.hookSize).toBeUndefined();
    expect(cut.hookWidth).toBeUndefined();
    expect(cut.hookPos).toBeUndefined();
  });

  it("refuses bad settings, settings without hook, and hook without clips (at start's finish too)", async () => {
    const bad = (hook: Record<string, unknown>) => refusal(startUpload(accessOf(a), details({ hook })));
    expect(await bad({ hook: "Hi", hook_color: "#FFFFFF" })).toMatch(/^hook_color must be one of yellow, white, black/);
    expect(await bad({ hook: "Hi", hook_size: 2 })).toMatch(/^hook_size is 3 to 14/);
    expect(await bad({ hook: "Hi", hook_seconds: 11 })).toMatch(/^hook_seconds is 0.5 to 10/);
    expect(await bad({ hook: "Hi", hook_pos: { x: 95, y: 50 } })).toMatch(/^hook_pos.x is 10 to 90/);
    expect(await bad({ hook: "x".repeat(121) })).toBe("Keep hook under 120 characters.");
    expect(await bad({ hook: "a\tb" })).toMatch(/only use line breaks/);
    expect(await bad({ hook_size: 9 })).toMatch(/^hook_seconds, hook_pos, hook_size, hook_color and hook_width go with hook/);
    expect(await bad({ hook_width: 50 })).toMatch(/go with hook/);
    expect(await bad({ hook: "Hi", hook_width: 29 })).toMatch(/^hook_width is 30 to 95/);
    expect(await bad({ hook: "Hi", hook_width: 96 })).toMatch(/^hook_width is 30 to 95/);
    expect(await bad({ hook: "Hi", hook_width: "50" })).toMatch(/hook_width|number/i);
    const ref = await started({ hook: { hook: "Hi" } });
    expect(await refusal(finishUpload(accessOf(a), ref))).toMatch(/only with clips/);
    const plain = await started({ cutId: "cut-b" });
    expect(await refusal(finishUpload(accessOf(a), plain, undefined, { hook: { hook: "Hi" } }))).toMatch(/only with clips/);
  });

  it("leaves a cut uploaded without clips, hook or captions exactly as before", async () => {
    const ref = await started();
    await finishUpload(accessOf(a), ref);
    const { cut } = await rowOf(ref);
    expect(cut).toMatchObject({ hook: "", hookBurned: "", hookOptions: ["Day one"] });
    for (const k of ["hookSize", "hookColor", "hookSeconds", "hookPos", "captions", "clips"]) expect(cut, k).not.toHaveProperty(k);
  });
});

describe("list_cuts", () => {
  it("reports the opening text settings and the caption lines with the reviewer's words", async () => {
    const ref = await started();
    await finishCutUpload.handler({ cut_ref: ref, clips: shots(), hook: "Watch this", hook_color: "black", captions: lines() }, ctxOf(a));
    const row = await rowOf(ref);
    // The reviewer corrected a word and turned them off.
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, captions: { ...row.cut.captions!, on: false, lines: [{ ...row.cut.captions!.lines[0], text: "We poured it all" }, row.cut.captions!.lines[1]] } } }).where(eq(schema.reelCuts.id, ref));
    const { cuts } = (await listCutsTool.handler({}, ctxOf(a))) as { cuts: Array<Record<string, unknown>> };
    const cut = cuts.find((c) => c.cutRef === ref)!;
    expect(cut.opening_text).toEqual({ text: "Watch this", seconds: 3, pos: { x: 50, y: 20 }, size: 7, color: "black", width: 88, burned: false });
    expect(cut.captions).toEqual({
      on: false,
      style: { y: 70, size: 6, color: "yellow", width: 88 },
      lines: [{ asset_id: clip, from: 2.2, to: 3.4, text: "We poured it all" }, { asset_id: clip, from: 3.6, to: 4.8, text: "in one day" }],
    });
    // Another workspace's list never shows them.
    const theirs = (await listCutsTool.handler({}, ctxOf(b))) as { cuts: Array<Record<string, unknown>> };
    expect(JSON.stringify(theirs)).not.toContain("We poured it");
  });

  it("says burned once the video has the text exactly, and leaves both out for a cut without clips", async () => {
    const ref = await started();
    await finishUpload(accessOf(a), ref, shots(), { hook: { hook: "Hi" } });
    const row = await rowOf(ref);
    await db.update(schema.reelCuts).set({ cut: { ...row.cut, hookBurned: "Hi", clips: { ...row.cut.clips!, burned: { value: "Hi", seconds: 3, x: 50, y: 20 } } } }).where(eq(schema.reelCuts.id, ref));
    const plain = await started({ cutId: "cut-plain" });
    await finishUpload(accessOf(a), plain);
    const { cuts } = (await listCutsTool.handler({}, ctxOf(a))) as { cuts: Array<Record<string, unknown>> };
    expect(cuts.find((c) => c.cutRef === ref)?.opening_text).toMatchObject({ text: "Hi", burned: true });
    const p = cuts.find((c) => c.cutRef === plain)!;
    expect(p).not.toHaveProperty("opening_text");
    expect(p).not.toHaveProperty("captions");
  });
});
