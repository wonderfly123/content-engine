/**
 * Extra reference photos of a person against a real (in-memory) Postgres: the limit of 8 (the main photo counts), the
 * photo_updated_at bump on every add and remove, brand checks (two brands of the SAME workspace), the references the
 * backfill reads (main first), and that deleting a person hands back every file to delete.
 */
import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { seedWorkspace, type TestDb } from "@/app/api/__tests__/separation/world";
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

import { createPerson, deletePerson, setPersonPhoto } from "../people";
import { addExtraPhoto, listExtraPhotos, MAX_PERSON_PHOTOS, photoRoom, referencePhotosByPerson, removeExtraPhoto } from "../people-photos";

let db: TestDb;
let brandA: string;
let brandB: string;

const newBrand = async (workspaceId: string, slug: string) => (await db.insert(schema.brands).values({ workspaceId, name: slug, slug, status: "active" }).returning())[0].id;
const stamp = async (personId: string) => (await db.select().from(schema.brandPeople).where(eq(schema.brandPeople.id, personId)))[0].photoUpdatedAt;
const key = (n: number) => `r2://ws/w/people/p/${n}.jpg`;

beforeAll(async () => {
  db = (await import("@/lib/db")).db as unknown as TestDb;
  const a = await seedWorkspace(db, "Photos", "00000000-0000-4000-8000-0000000000b1");
  brandA = await newBrand(a.workspaceId, "photos-a");
  brandB = await newBrand(a.workspaceId, "photos-b");
});

describe("extra reference photos", () => {
  it("adds and lists them oldest first, and bumps photo_updated_at on add and on remove", async () => {
    const p = await createPerson(brandA, { name: "Jordan" });
    expect(await stamp(p.id)).toBeNull();
    const first = await addExtraPhoto(p.id, brandA, key(1));
    expect(first).toMatchObject({ ok: true, photo: { source: "upload", assetId: null } });
    const afterAdd = await stamp(p.id);
    expect(afterAdd).toBeInstanceOf(Date);
    await new Promise((r) => setTimeout(r, 5));
    await addExtraPhoto(p.id, brandA, key(2));
    expect((await listExtraPhotos(p.id, brandA)).map((r) => r.photo)).toEqual([key(1), key(2)]);
    const afterSecond = await stamp(p.id);
    expect(afterSecond!.getTime()).toBeGreaterThan(afterAdd!.getTime());
    await new Promise((r) => setTimeout(r, 5));
    if (!first.ok) throw new Error("unreachable");
    expect(await removeExtraPhoto(p.id, brandA, first.photo.id)).toEqual({ photo: key(1) });
    expect((await stamp(p.id))!.getTime()).toBeGreaterThan(afterSecond!.getTime());
    expect((await listExtraPhotos(p.id, brandA)).map((r) => r.photo)).toEqual([key(2)]);
  });

  it("stops at 8 photos in all, the main photo included, and frees room when one is removed", async () => {
    const p = await createPerson(brandA, { name: "Full house" });
    await setPersonPhoto(p.id, brandA, key(0));
    expect(await photoRoom(p.id, brandA)).toBe(MAX_PERSON_PHOTOS - 1);
    for (let i = 1; i < MAX_PERSON_PHOTOS; i++) expect((await addExtraPhoto(p.id, brandA, key(i))).ok).toBe(true);
    expect(await photoRoom(p.id, brandA)).toBe(0);
    expect(await addExtraPhoto(p.id, brandA, key(99))).toEqual({ ok: false, reason: "full" });
    expect(await listExtraPhotos(p.id, brandA)).toHaveLength(MAX_PERSON_PHOTOS - 1);
    const [one] = await listExtraPhotos(p.id, brandA);
    await removeExtraPhoto(p.id, brandA, one.id);
    expect(await photoRoom(p.id, brandA)).toBe(1);
  });

  it("never reads or writes another brand's person, and a photo id only works on its own person", async () => {
    const mine = await createPerson(brandA, { name: "Mine" });
    const theirs = await createPerson(brandB, { name: "Theirs" });
    const added = await addExtraPhoto(theirs.id, brandB, key(7));
    if (!added.ok) throw new Error("unreachable");
    expect(await addExtraPhoto(theirs.id, brandA, key(8))).toEqual({ ok: false, reason: "not_found" });
    expect(await listExtraPhotos(theirs.id, brandA)).toEqual([]);
    expect(await photoRoom(theirs.id, brandA)).toBeNull();
    expect(await removeExtraPhoto(theirs.id, brandA, added.photo.id)).toBeNull();
    expect(await removeExtraPhoto(mine.id, brandA, added.photo.id)).toBeNull();
    expect(await listExtraPhotos(theirs.id, brandB)).toHaveLength(1);
    expect(await stamp(mine.id)).toBeNull();
  });

  it("gives the backfill every photo per person, the main one first, and skips people with none", async () => {
    const brand = await newBrand((await db.select().from(schema.brands).where(eq(schema.brands.id, brandA)))[0].workspaceId, "photos-c");
    const withBoth = await createPerson(brand, { name: "Both" });
    const onlyExtra = await createPerson(brand, { name: "Only extra" });
    const nobody = await createPerson(brand, { name: "Nobody" });
    await setPersonPhoto(withBoth.id, brand, key(10));
    await addExtraPhoto(withBoth.id, brand, key(11));
    await addExtraPhoto(withBoth.id, brand, key(12));
    await addExtraPhoto(onlyExtra.id, brand, key(13));
    const refs = await referencePhotosByPerson(brand);
    expect(refs.get(withBoth.id)).toEqual([key(10), key(11), key(12)]);
    expect(refs.get(onlyExtra.id)).toEqual([key(13)]);
    expect(refs.has(nobody.id)).toBe(false);
  });

  it("deleting a person removes the extra rows and says which files to delete", async () => {
    const p = await createPerson(brandA, { name: "Leaving" });
    await setPersonPhoto(p.id, brandA, key(20));
    await addExtraPhoto(p.id, brandA, key(21));
    expect(await deletePerson(p.id, brandB)).toBeNull();
    const gone = await deletePerson(p.id, brandA);
    expect(gone).toMatchObject({ photo: key(20), extraPhotos: [key(21)] });
    expect(await db.select().from(schema.brandPeoplePhotos).where(eq(schema.brandPeoplePhotos.personId, p.id))).toEqual([]);
  });
});
