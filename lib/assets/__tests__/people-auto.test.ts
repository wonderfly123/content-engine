/**
 * The face matcher's results written against a real (in-memory) Postgres: only tagged rows count, a hand tag always
 * wins, a rejected tag never comes back, stale automatic rows are cleared, videos carry on-screen times, and nothing
 * crosses brands. Plus the pure plan.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type Seeded, type TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgres://test:test@localhost/test";
  process.env.TOKEN_ENCRYPTION_KEY ??= "0000000000000000000000000000000000000000000000000000000000000000";
  for (const key of ["R2_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET"]) delete process.env[key];
});
vi.mock("@/lib/db", async () => {
  const actual = await vi.importActual<typeof import("@/lib/db")>("@/lib/db");
  const { makeTestDb } = await import("@/app/api/__tests__/separation/world");
  return { ...actual, db: await makeTestDb() };
});

import { createPerson, listPeople, peopleOfAsset, tagAsset, untagAsset } from "../people";
import { planAutoMatches, upsertAutoMatches, type AutoMatch } from "../people-auto";
import { countAssets } from "../list";
import { listAssetsQuerySchema } from "../types";

let db: TestDb;
let a: Seeded;
let brand: string;
let other: string;

const newBrand = async (slug: string) => (await db.insert(schema.brands).values({ workspaceId: a.workspaceId, name: slug, slug, status: "active" }).returning())[0].id;
const newAsset = async (brandId: string, label: string, kind: "video" | "image" = "video") =>
  (await db.insert(schema.assets).values({ brandId, kind, label, storageUrl: "r2://x", durationSec: 30 }).returning())[0].id;
const row = async (assetId: string, personId: string) =>
  (await db.select().from(schema.assetPeople).where(and(eq(schema.assetPeople.assetId, assetId), eq(schema.assetPeople.personId, personId))))[0];
const hit = (personId: string, status: AutoMatch["status"] = "tagged", ranges: AutoMatch["ranges"] = [{ start: 4, end: 11 }]): AutoMatch => ({
  personId,
  status,
  confidence: status === "tagged" ? 0.52 : 0.33,
  ranges,
  secondsOnScreen: ranges ? ranges.reduce((n, r) => n + r.end - r.start, 0) : null,
});

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  a = await seedWorkspace(db, "Alpha", "00000000-0000-4000-8000-00000000000a");
  brand = await newBrand("auto-a");
  other = await newBrand("auto-b");
});

describe("automatic tags", () => {
  it("adds tags and suggestions; only tags count, and videos carry when the person is on screen", async () => {
    const jo = (await createPerson(brand, { name: "Jo" })).id;
    const sam = (await createPerson(brand, { name: "Sam" })).id;
    const clip = await newAsset(brand, "Clip");
    const photo = await newAsset(brand, "Photo", "image");
    const out = await upsertAutoMatches(brand, [{ assetId: clip, matches: [hit(jo), hit(sam, "suggested")] }, { assetId: photo, matches: [hit(jo, "tagged", null)] }], [jo, sam]);
    expect(out.plan.writes.map((w) => w.action)).toEqual(["add", "add", "add"]);
    expect(await peopleOfAsset(clip, brand)).toEqual([
      { id: jo, name: "Jo", photoUrl: null, source: "auto", confidence: expect.closeTo(0.52, 5), ranges: [{ start: 4, end: 11 }], secondsOnScreen: 7 },
    ]);
    expect((await peopleOfAsset(clip, brand, "suggested")).map((p) => p.name)).toEqual(["Sam"]);
    expect((await peopleOfAsset(photo, brand))[0]).not.toHaveProperty("ranges");
    const people = await listPeople(brand);
    expect(people.map((p) => [p.name, p.assetCount])).toEqual([["Jo", 2], ["Sam", 0]]);
    expect(await countAssets(listAssetsQuerySchema.parse({ brandId: brand, person: [sam] }))).toBe(0);
    const [asset] = await db.select().from(schema.assets).where(eq(schema.assets.id, clip));
    expect(asset.peopleMatchedAt).toBeInstanceOf(Date);
  });

  it("never changes or downgrades a hand tag, but fills in its on-screen times", async () => {
    const p = (await createPerson(brand, { name: "Hand" })).id;
    const clip = await newAsset(brand, "Hand clip");
    await tagAsset(clip, brand, p, a.user.userId);
    const out = await upsertAutoMatches(brand, [{ assetId: clip, matches: [hit(p, "suggested")] }], [p]);
    expect(out.plan.writes[0].action).toBe("fill_hand_tag");
    expect(await row(clip, p)).toMatchObject({ source: "person", status: "tagged", ranges: [{ start: 4, end: 11 }] });
    // Not found at all on a later run: the hand tag stays.
    await upsertAutoMatches(brand, [{ assetId: clip, matches: [] }], [p]);
    expect(await row(clip, p)).toMatchObject({ source: "person", status: "tagged" });
  });

  it("taking an automatic tag off by hand rejects it, and the matcher never brings it back", async () => {
    const p = (await createPerson(brand, { name: "Not them" })).id;
    const clip = await newAsset(brand, "Lookalike clip");
    await upsertAutoMatches(brand, [{ assetId: clip, matches: [hit(p)] }], [p]);
    expect(await untagAsset(clip, brand, p)).toBe(true);
    expect(await row(clip, p)).toMatchObject({ source: "auto", status: "rejected" });
    const again = await upsertAutoMatches(brand, [{ assetId: clip, matches: [hit(p)] }], [p]);
    expect(again.plan.rejectedKept).toBe(1);
    expect(await row(clip, p)).toMatchObject({ status: "rejected" });
    expect(await peopleOfAsset(clip, brand)).toEqual([]);
    // A person can still tag them by hand afterwards.
    await tagAsset(clip, brand, p, null);
    expect(await row(clip, p)).toMatchObject({ source: "person", status: "tagged" });
  });

  it("confirming a suggestion makes it a hand tag", async () => {
    const p = (await createPerson(brand, { name: "Maybe" })).id;
    const clip = await newAsset(brand, "Maybe clip");
    await upsertAutoMatches(brand, [{ assetId: clip, matches: [hit(p, "suggested")] }], [p]);
    await tagAsset(clip, brand, p, a.user.userId);
    expect(await row(clip, p)).toMatchObject({ source: "person", status: "tagged", addedBy: a.user.userId, ranges: [{ start: 4, end: 11 }] });
  });

  it("clears an automatic tag the matcher no longer finds, only for people it looked for", async () => {
    const p = (await createPerson(brand, { name: "Gone" })).id;
    const q = (await createPerson(brand, { name: "Unchecked" })).id;
    const clip = await newAsset(brand, "Rerun clip");
    await upsertAutoMatches(brand, [{ assetId: clip, matches: [hit(p), hit(q)] }], [p, q]);
    const out = await upsertAutoMatches(brand, [{ assetId: clip, matches: [] }], [p]);
    expect(out.plan.clears).toEqual([{ assetId: clip, personId: p }]);
    expect(await row(clip, p)).toBeUndefined();
    expect(await row(clip, q)).toMatchObject({ status: "tagged" });
  });

  it("never writes another brand's person or asset, and a dry run writes nothing", async () => {
    const mine = (await createPerson(brand, { name: "Mine" })).id;
    const theirs = (await createPerson(other, { name: "Theirs" })).id;
    const myClip = await newAsset(brand, "My clip");
    const theirClip = await newAsset(other, "Their clip");
    const dry = await upsertAutoMatches(brand, [{ assetId: myClip, matches: [hit(mine)] }], [mine], { dryRun: true });
    expect(dry.plan.writes).toHaveLength(1);
    expect(await row(myClip, mine)).toBeUndefined();
    const out = await upsertAutoMatches(brand, [{ assetId: myClip, matches: [hit(mine), hit(theirs)] }, { assetId: theirClip, matches: [hit(mine)] }], [mine, theirs]);
    expect(out.skippedAssets).toEqual([theirClip]);
    expect(out.skippedPeople).toEqual([theirs]);
    expect(await row(myClip, theirs)).toBeUndefined();
    expect(await row(theirClip, mine)).toBeUndefined();
    expect(await row(myClip, mine)).toMatchObject({ source: "auto", status: "tagged" });
    const [their] = await db.select().from(schema.assets).where(eq(schema.assets.id, theirClip));
    expect(their.peopleMatchedAt).toBeNull();
  });
});

describe("planAutoMatches", () => {
  it("decides each row from what is there", () => {
    const existing = [
      { assetId: "a", personId: "hand", source: "person" as const, status: "tagged" as const },
      { assetId: "a", personId: "no", source: "auto" as const, status: "rejected" as const },
      { assetId: "a", personId: "stale", source: "auto" as const, status: "suggested" as const },
      { assetId: "b", personId: "stale", source: "auto" as const, status: "tagged" as const },
    ];
    const plan = planAutoMatches(existing, [{ assetId: "a", matches: [hit("hand"), hit("no"), hit("new"), hit("new")] }], new Set(["hand", "no", "new", "stale"]));
    expect(plan.writes.map((w) => [w.personId, w.action])).toEqual([["hand", "fill_hand_tag"], ["new", "add"]]);
    expect(plan.rejectedKept).toBe(1);
    // Asset b was not looked at this time: its row stays.
    expect(plan.clears).toEqual([{ assetId: "a", personId: "stale" }]);
  });
});
