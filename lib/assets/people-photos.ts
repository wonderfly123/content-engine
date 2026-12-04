/**
 * Extra reference photos of a person (Assets > People). `brand_people.photo` stays the main photo shown on cards; the
 * rest live in `brand_people_photos`. A person has at most MAX_PERSON_PHOTOS in all (the main one counts). The face
 * matcher compares footage to every one of them. Adding or removing any reference photo, the main one included
 * (setPersonPhoto), bumps `brand_people.photo_updated_at` so assets are looked at again.
 *
 * Every function takes the brand the caller was checked against, and only reads or writes a person of that brand.
 * Storage keys are built server-side (lib/assets/people-photo.ts); these functions only hold the r2:// reference.
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import { brandPeople, brandPeoplePhotos, type PersonPhotoSource } from "@/lib/db/schema";
import { photoUrlOf } from "./people";

/** Photos one person may have, the main one included. */
export const MAX_PERSON_PHOTOS = 8;

export type PersonPhotoRow = typeof brandPeoplePhotos.$inferSelect;

/** An extra photo as the app sees it: a short-lived link, never the storage key. */
export interface PersonPhotoView {
  id: string;
  photoUrl: string | null;
  source: PersonPhotoSource;
  createdAt: Date;
}

export const viewPersonPhoto = (p: PersonPhotoRow): PersonPhotoView => ({ id: p.id, photoUrl: photoUrlOf(p.photo), source: p.source, createdAt: p.createdAt });

/** The person's extra photos, oldest first. Empty when the person is not the brand's. */
export async function listExtraPhotos(personId: string, brandId: string): Promise<PersonPhotoRow[]> {
  return db
    .select({ photo: brandPeoplePhotos })
    .from(brandPeoplePhotos)
    .innerJoin(brandPeople, eq(brandPeople.id, brandPeoplePhotos.personId))
    .where(and(eq(brandPeoplePhotos.personId, personId), eq(brandPeople.brandId, brandId)))
    .orderBy(asc(brandPeoplePhotos.createdAt), asc(brandPeoplePhotos.id))
    .then((rows) => rows.map((r) => r.photo));
}

/** How many more photos the person can have: the limit less the main photo (if any) and the extras. Null when the person is not the brand's. */
export async function photoRoom(personId: string, brandId: string): Promise<number | null> {
  const [person] = await db.select({ photo: brandPeople.photo }).from(brandPeople).where(and(eq(brandPeople.id, personId), eq(brandPeople.brandId, brandId))).limit(1);
  if (!person) return null;
  const extras = await listExtraPhotos(personId, brandId);
  return Math.max(0, MAX_PERSON_PHOTOS - extras.length - (person.photo ? 1 : 0));
}

export type AddPhotoResult = { ok: true; photo: PersonPhotoRow } | { ok: false; reason: "not_found" | "full" };

/** Adds an extra reference photo (an r2:// reference). Refuses past the limit; the caller then deletes the file it stored. */
export async function addExtraPhoto(
  personId: string,
  brandId: string,
  photo: string,
  opts: { source?: PersonPhotoSource; assetId?: string | null } = {},
): Promise<AddPhotoResult> {
  return db.transaction(async (tx) => {
    const [person] = await tx.select().from(brandPeople).where(and(eq(brandPeople.id, personId), eq(brandPeople.brandId, brandId))).limit(1);
    if (!person) return { ok: false as const, reason: "not_found" as const };
    const have = await tx.select({ id: brandPeoplePhotos.id }).from(brandPeoplePhotos).where(eq(brandPeoplePhotos.personId, personId));
    if (have.length + (person.photo ? 1 : 0) >= MAX_PERSON_PHOTOS) return { ok: false as const, reason: "full" as const };
    const [row] = await tx.insert(brandPeoplePhotos).values({ personId, photo, source: opts.source ?? "upload", assetId: opts.assetId ?? null }).returning();
    await tx.update(brandPeople).set({ photoUpdatedAt: new Date() }).where(eq(brandPeople.id, personId));
    return { ok: true as const, photo: row };
  });
}

/** Removes one extra photo of the person; answers the stored reference so the caller can delete the file. Null when the person or the photo is not the brand's. */
export async function removeExtraPhoto(personId: string, brandId: string, photoId: string): Promise<{ photo: string } | null> {
  return db.transaction(async (tx) => {
    const [person] = await tx.select({ id: brandPeople.id }).from(brandPeople).where(and(eq(brandPeople.id, personId), eq(brandPeople.brandId, brandId))).limit(1);
    if (!person) return null;
    const [row] = await tx.delete(brandPeoplePhotos).where(and(eq(brandPeoplePhotos.id, photoId), eq(brandPeoplePhotos.personId, personId))).returning();
    if (!row) return null;
    await tx.update(brandPeople).set({ photoUpdatedAt: new Date() }).where(eq(brandPeople.id, personId));
    return { photo: row.photo };
  });
}

/** Every reference photo (r2:// references) of each of the brand's people, the main photo first. People with none are absent. */
export async function referencePhotosByPerson(brandId: string): Promise<Map<string, string[]>> {
  const people = await db.select({ id: brandPeople.id, photo: brandPeople.photo }).from(brandPeople).where(eq(brandPeople.brandId, brandId));
  const out = new Map<string, string[]>();
  for (const p of people) if (p.photo) out.set(p.id, [p.photo]);
  if (people.length === 0) return out;
  const extras = await db
    .select({ personId: brandPeoplePhotos.personId, photo: brandPeoplePhotos.photo })
    .from(brandPeoplePhotos)
    .where(inArray(brandPeoplePhotos.personId, people.map((p) => p.id)))
    .orderBy(asc(brandPeoplePhotos.createdAt), asc(brandPeoplePhotos.id));
  for (const e of extras) out.set(e.personId, [...(out.get(e.personId) ?? []), e.photo]);
  return out;
}
