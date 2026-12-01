/** The digest against a real (in-memory) Postgres, with the mailer mocked: nothing is ever sent. */
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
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

import { DIGEST_WINDOW_MS, digestEmail, sendTaggingDigest, throttleOpen } from "../tagging-alerts";
import { RateLimiter } from "../rate-limit";
import { reportEmail, reportSchema } from "../upload-report";

let db: TestDb;
let a: Seeded;
let brandId: string;
const NOW = new Date("2026-11-30T12:00:00Z");

const failed = async (label: string, over: Record<string, unknown> = {}) =>
  (await db.insert(schema.assets).values({ brandId, kind: "video", label, storageUrl: "r2://x", describeStatus: "failed", describeError: "No frames could be made for this video.", sourcePath: `app-upload/x/${label}.mov`, createdAt: new Date("2026-11-30T11:00:00Z"), ...over }).returning())[0].id;
const ai = async (id: string) => (await db.select({ j: schema.assets.aiJson }).from(schema.assets).where(eq(schema.assets.id, id)))[0].j;

beforeEach(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  if (!a) a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  [{ id: brandId }] = await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: "Windandsea", slug: `w-${Math.random()}`, status: "active" }).returning();
});

describe("sendTaggingDigest", () => {
  it("sends ONE email for the brand's failures, lists them, and marks them as reported", async () => {
    const one = await failed("a");
    const two = await failed("b");
    await db.insert(schema.assets).values({ brandId, kind: "image", label: "fine", storageUrl: "r2://y", describeStatus: "done", createdAt: new Date("2026-11-30T11:00:00Z") });
    const send = vi.fn(async () => ({ sent: true as const }));
    expect(await sendTaggingDigest(brandId, { now: NOW, send })).toEqual({ sent: true });
    expect(send).toHaveBeenCalledTimes(1);
    const mail = (send.mock.calls[0] as unknown as [{ subject: string; lines: string[] }])[0];
    expect(mail.subject).toBe("[Nekter] 2 uploads not tagged: Windandsea");
    expect(mail.lines.join("\n")).toContain("a.mov (video): No frames could be made for this video.");
    expect(mail.lines.join("\n")).toContain(`/assets/${one}`);
    expect((await ai(one))?.alertedAt).toBe(NOW.toISOString());
    expect((await ai(two))?.alertedAt).toBe(NOW.toISOString());
  });

  it("throttles: nothing more within 10 minutes of the last digest, then the new failures go out", async () => {
    await failed("a");
    const send = vi.fn(async () => ({ sent: true as const }));
    await sendTaggingDigest(brandId, { now: NOW, send });
    const later = await failed("b");
    expect(await sendTaggingDigest(brandId, { now: new Date(NOW.getTime() + 5 * 60_000), send })).toMatchObject({ sent: false, reason: expect.stringContaining("10 minutes") });
    expect(send).toHaveBeenCalledTimes(1);
    expect(await sendTaggingDigest(brandId, { now: new Date(NOW.getTime() + 11 * 60_000), send })).toEqual({ sent: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect((send.mock.calls[1] as unknown as [{ subject: string }])[0].subject).toBe("[Nekter] 1 upload not tagged: Windandsea");
    expect((await ai(later))?.alertedAt).toBeTruthy();
  });

  it("does not report old failures or other brands', and says so when there is nothing", async () => {
    await failed("old", { createdAt: new Date("2026-11-20T00:00:00Z") });
    const send = vi.fn(async () => ({ sent: true as const }));
    expect(await sendTaggingDigest(brandId, { now: NOW, send })).toMatchObject({ sent: false, reason: "Nothing new to report." });
    expect(send).not.toHaveBeenCalled();
  });

  it("takes the marks back when the email could not be sent, so a later failure includes them", async () => {
    const id = await failed("a");
    const down = vi.fn(async () => ({ sent: false as const, reason: "SMTP is not configured." }));
    expect(await sendTaggingDigest(brandId, { now: NOW, send: down })).toMatchObject({ sent: false });
    expect(await ai(id)).toBeNull(); // the placeholder ai_json is removed again
    const send = vi.fn(async () => ({ sent: true as const }));
    expect(await sendTaggingDigest(brandId, { now: NOW, send })).toEqual({ sent: true });
  });

  it("keeps a real ai_json when taking a mark back", async () => {
    const id = await failed("a", { aiJson: { v: 1, model: "claude-haiku-4-5-20251001", inputTokens: 1, outputTokens: 1, costUsd: 0, looked: "photo" } });
    await sendTaggingDigest(brandId, { now: NOW, send: async () => ({ sent: false as const, reason: "x" }) });
    const j = await ai(id);
    expect(j?.model).toBe("claude-haiku-4-5-20251001");
    expect(j).not.toHaveProperty("alertedAt");
  });
});

describe("pure parts", () => {
  it("throttle opens after the window", () => {
    expect(DIGEST_WINDOW_MS).toBe(600_000);
    expect(throttleOpen(null, NOW)).toBe(true);
    expect(throttleOpen(new Date(NOW.getTime() - 9 * 60_000), NOW)).toBe(false);
    expect(throttleOpen(new Date(NOW.getTime() - 10 * 60_000), NOW)).toBe(true);
  });

  it("the digest lists 20 and counts the rest, and carries only safe facts", () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `id${i}`, fileName: `f${i}.mov`, kind: "video", event: "Tarte", error: "No frames could be made for this video." }));
    const m = digestEmail("Windandsea", many, 25);
    expect(m.lines.filter((l) => l.startsWith("- "))).toHaveLength(20);
    expect(m.lines).toContain("...and 5 more.");
    expect(m.lines.join("\n")).not.toMatch(/X-Amz|Signature/);
  });

  it("the batch report: validated, rate limited, and one email for the whole batch", () => {
    const ok = { brandId: "11111111-1111-4111-8111-111111111111", files: [{ name: "a.mov", size: 5 * 1024 ** 2, stage: "upload", message: "The connection dropped." }] };
    expect(reportSchema.safeParse(ok).success).toBe(true);
    for (const bad of [{ ...ok, files: [] }, { ...ok, files: [{ ...ok.files[0], stage: "boom" }] }, { ...ok, brandId: "x" }]) expect(reportSchema.safeParse(bad).success).toBe(false);
    const m = reportEmail("Windandsea", "me@example.test", ok.files as never);
    expect(m.subject).toBe("[Nekter] 1 file failed to upload: Windandsea");
    expect(m.lines.join("\n")).toContain('a.mov (5 MB) failed at "upload": The connection dropped.');
    const rl = new RateLimiter(2, 1000);
    expect([rl.allow("u", 0), rl.allow("u", 1), rl.allow("u", 2), rl.allow("v", 2), rl.allow("u", 1500)]).toEqual([true, true, false, true, true]);
  });
});
