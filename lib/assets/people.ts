/**
 * People in a brand's footage (Assets > People) and the assets they are tagged in. Tagged by hand, or found by the face
 * matcher (lib/assets/people-auto.ts); the AI tagger never names a person, and these tags are not `assets.tags`.
 *
 * Only `status` tagged counts: lists, counts, filters and the connector never show a suggested or rejected row.
 * Taking someone off an asset by hand keeps the row as rejected, so the matcher never puts them back.
 *
 * Every function takes the brand the caller was checked against and only reads or writes that brand's rows. A tag joins
 * an asset and a person, and is only ever made when BOTH belong to that brand, so a person of brand A can never be put on
 * an asset of brand B.
 */
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { assetPeople, assets, brandPeople, brandPeoplePhotos, type AssetPersonSource } from "@/lib/db/schema";
import { parseHandles } from "@/lib/publishing/collab-suggestions";
import { R2_URI_PREFIX, resolveStorageUrl } from "@/lib/storage/r2";
import { parseRanges, type TimeRange } from "./people-ranges";

export type PersonRow = typeof brandPeople.$inferSelect;

export const PERSON_NAME_MAX = 80;
export const PERSON_NOTES_MAX = 2000;
/** The most assets one bulk tag or untag call may name. */
export const BULK_TAG_MAX = 500;

const name = z.string().trim().min(1, "Give the person a name.").max(PERSON_NAME_MAX);
const notes = z.string().trim().max(PERSON_NOTES_MAX).nullable();

/** GET /api/assets/people */
export const listPeopleQuerySchema = z.object({ brandId: z.string().uuid() });
/** POST /api/assets/people */
export const createPersonSchema = z.object({ brandId: z.string().uuid(), name, notes: notes.optional() }).strict();
/** PATCH /api/assets/people/[id]: rename, or change the notes (null clears them). */
/** One Instagram username (or blank / null for none), cleaned and checked here; never trusts the client's cleaning. */
const instagramHandle = z
  .string()
  .max(80)
  .nullable()
  .transform((v, ctx) => {
    const r = parseHandles(v ?? "", 1);
    if (!r.ok) {
      ctx.addIssue({ code: "custom", message: r.problem });
      return z.NEVER;
    }
    return r.handles[0] ?? null;
  });
export const updatePersonSchema = z.object({ name, notes, instagramHandle }).partial().strict();
export type UpdatePerson = z.infer<typeof updatePersonSchema>;
/** POST /api/assets/[id]/people and DELETE ...?personId= */
export const assetPersonSchema = z.object({ personId: z.string().uuid() }).strict();
/** POST /api/assets/people/tag: one person added to (or taken off) many assets of the brand. */
export const bulkTagSchema = z
  .object({
    brandId: z.string().uuid(),
    personId: z.string().uuid(),
    assetIds: z.array(z.string().uuid()).min(1).max(BULK_TAG_MAX),
    action: z.enum(["add", "remove"]).default("add"),
  })
  .strict();

export class PersonNameTakenError extends Error {
  constructor() {
    super("Someone of this brand already has that name.");
    this.name = "PersonNameTakenError";
  }
}

/** A person as the app and the connector see them: the photo is a short-lived link, never the storage key. */
export interface PersonView {
  id: string;
  name: string;
  photoUrl: string | null;
  notes: string | null;
  /** The person's Instagram username (no "@"), or null. */
  instagramHandle: string | null;
  createdAt: Date;
}

export interface PersonWithCount extends PersonView {
  /** Assets (not archived) the person is tagged in. */
  assetCount: number;
}

/** A person on an asset (chips on the asset page, names in the connector). */
export interface AssetPerson {
  id: string;
  name: string;
  photoUrl: string | null;
  /** person (by hand) or auto (the face matcher). */
  source: AssetPersonSource;
  /** The matcher's similarity to the person's photo; null when it never looked. */
  confidence: number | null;
  /** Videos the matcher looked at: when the person is on screen, and for how long in all. */
  ranges?: TimeRange[];
  secondsOnScreen?: number | null;
}

/** Which rows a read returns: the tags (everywhere), or the matcher's suggestions waiting for a person. */
export type AssetPeopleView = "tagged" | "suggested";

/** A tag that counts (the library, counts, the connector). Built on use, not at import (tests mock the schema). */
const counted = () => eq(assetPeople.status, "tagged");

const PHOTO_SECONDS = 6 * 60 * 60;

/** A link the browser can open for a stored photo; null when there is none or storage is not set up. */
export function photoUrlOf(photo: string | null | undefined): string | null {
  if (!photo) return null;
  if (!photo.startsWith(R2_URI_PREFIX)) return /^https:\/\//i.test(photo) ? photo : null;
  try {
    return resolveStorageUrl(photo, PHOTO_SECONDS);
  } catch {
    return null;
  }
}

export const viewPerson = (p: PersonRow): PersonView => ({ id: p.id, name: p.name, photoUrl: photoUrlOf(p.photo), notes: p.notes, instagramHandle: p.instagramHandle ?? null, createdAt: p.createdAt });

/** Two or more spaces become one, so "Jordan  M" and "Jordan M" are the same name. Pure. */
export const cleanPersonName = (s: string): string => s.trim().replace(/\s+/g, " ");

/** The brand's people, A to Z, each with how many live (not archived) assets they are tagged in. */
export async function listPeople(brandId: string): Promise<PersonWithCount[]> {
  const rows = await db
    .select({ person: brandPeople, assetCount: sql<number>`count(${assets.id})::int` })
    .from(brandPeople)
    .leftJoin(assetPeople, and(eq(assetPeople.personId, brandPeople.id), counted()))
    .leftJoin(assets, and(eq(assets.id, assetPeople.assetId), eq(assets.archived, false)))
    .where(eq(brandPeople.brandId, brandId))
    .groupBy(brandPeople.id)
    .orderBy(sql`lower(${brandPeople.name})`, asc(brandPeople.id));
  return rows.map((r) => ({ ...viewPerson(r.person), assetCount: Number(r.assetCount) }));
}

/** One person of the brand, or null. */
export async function getPerson(personId: string, brandId: string): Promise<PersonRow | null> {
  const [row] = await db.select().from(brandPeople).where(and(eq(brandPeople.id, personId), eq(brandPeople.brandId, brandId))).limit(1);
  return row ?? null;
}

/** Adds a person to the brand. Throws PersonNameTakenError when the name (any case) is already used in the brand. */
export async function createPerson(brandId: string, input: { name: string; notes?: string | null }): Promise<PersonRow> {
  const [row] = await db
    .insert(brandPeople)
    .values({ brandId, name: cleanPersonName(input.name), notes: input.notes || null })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new PersonNameTakenError();
  return row;
}

/** Renames a person or changes the notes. Null when the person is not the brand's. */
export async function updatePerson(personId: string, brandId: string, patch: UpdatePerson): Promise<PersonRow | null> {
  const set: Partial<typeof brandPeople.$inferInsert> = {};
  if (patch.name !== undefined) {
    set.name = cleanPersonName(patch.name);
    const [clash] = await db
      .select({ id: brandPeople.id })
      .from(brandPeople)
      .where(and(eq(brandPeople.brandId, brandId), ne(brandPeople.id, personId), sql`lower(${brandPeople.name}) = lower(${set.name})`))
      .limit(1);
    if (clash) throw new PersonNameTakenError();
  }
  if (patch.notes !== undefined) set.notes = patch.notes || null;
  if (patch.instagramHandle !== undefined) set.instagramHandle = patch.instagramHandle;
  if (Object.keys(set).length === 0) return getPerson(personId, brandId);
  const [row] = await db.update(brandPeople).set(set).where(and(eq(brandPeople.id, personId), eq(brandPeople.brandId, brandId))).returning();
  return row ?? null;
}

/** Sets (or clears) the stored photo. Returns the photo it replaced, so the caller can delete that file; null when the person is not the brand's. */
export async function setPersonPhoto(personId: string, brandId: string, photo: string | null): Promise<{ previous: string | null; person: PersonRow } | null> {
  const before = await getPerson(personId, brandId);
  if (!before) return null;
  const [row] = await db.update(brandPeople).set({ photo, photoUpdatedAt: new Date() }).where(and(eq(brandPeople.id, personId), eq(brandPeople.brandId, brandId))).returning();
  return row ? { previous: before.photo, person: row } : null;
}

/** Removes a person and (by cascade) every tag and extra photo of theirs (the caller deletes the files); assets are never touched. Null when the person is not the brand's. */
export async function deletePerson(personId: string, brandId: string): Promise<{ photo: string | null; extraPhotos: string[]; tagsRemoved: number } | null> {
  return db.transaction(async (tx) => {
    const [person] = await tx.select().from(brandPeople).where(and(eq(brandPeople.id, personId), eq(brandPeople.brandId, brandId))).limit(1);
    if (!person) return null;
    const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(assetPeople).where(and(eq(assetPeople.personId, personId), ne(assetPeople.status, "rejected")));
    const extras = await tx.select({ photo: brandPeoplePhotos.photo }).from(brandPeoplePhotos).where(eq(brandPeoplePhotos.personId, personId));
    await tx.delete(brandPeople).where(eq(brandPeople.id, personId));
    return { photo: person.photo, extraPhotos: extras.map((e) => e.photo), tagsRemoved: Number(n) };
  });
}

/**
 * The people on each of these assets of the brand, A to Z: the tags, or with `view` suggested the matcher's suggestions.
 * Videos carry when each person is on screen once the matcher has looked. Assets with nobody are absent from the map.
 */
export async function peopleOfAssets(assetIds: readonly string[], brandId: string, view: AssetPeopleView = "tagged"): Promise<Map<string, AssetPerson[]>> {
  const out = new Map<string, AssetPerson[]>();
  if (assetIds.length === 0) return out;
  const rows = await db
    .select({
      assetId: assetPeople.assetId,
      id: brandPeople.id,
      name: brandPeople.name,
      photo: brandPeople.photo,
      source: assetPeople.source,
      confidence: assetPeople.confidence,
      ranges: assetPeople.ranges,
      secondsOnScreen: assetPeople.secondsOnScreen,
      kind: assets.kind,
    })
    .from(assetPeople)
    .innerJoin(brandPeople, eq(brandPeople.id, assetPeople.personId))
    .innerJoin(assets, eq(assets.id, assetPeople.assetId))
    .where(and(inArray(assetPeople.assetId, [...assetIds]), eq(brandPeople.brandId, brandId), eq(assets.brandId, brandId), eq(assetPeople.status, view)))
    .orderBy(sql`lower(${brandPeople.name})`);
  for (const r of rows) {
    const list = out.get(r.assetId) ?? [];
    const person: AssetPerson = { id: r.id, name: r.name, photoUrl: photoUrlOf(r.photo), source: r.source, confidence: r.confidence };
    if (r.kind === "video" && r.ranges) {
      person.ranges = parseRanges(r.ranges);
      person.secondsOnScreen = r.secondsOnScreen;
    }
    list.push(person);
    out.set(r.assetId, list);
  }
  return out;
}

/** The people on one asset of the brand (or, with `view` suggested, the matcher's suggestions for it). */
export async function peopleOfAsset(assetId: string, brandId: string, view: AssetPeopleView = "tagged"): Promise<AssetPerson[]> {
  return (await peopleOfAssets([assetId], brandId, view)).get(assetId) ?? [];
}

/** The ids among these that are assets of the brand. */
export async function brandAssetIds(brandId: string, assetIds: readonly string[]): Promise<string[]> {
  if (assetIds.length === 0) return [];
  const rows = await db.select({ id: assets.id }).from(assets).where(and(eq(assets.brandId, brandId), inArray(assets.id, [...new Set(assetIds)])));
  return rows.map((r) => r.id);
}

export interface BulkTagResult {
  /** Assets the change was made on (already tagged / not tagged ones count as done). */
  done: number;
  /** Ids that are not assets of the brand: nothing was done to them. */
  skipped: number;
}

/**
 * Puts one person on many assets by hand. Only the brand's own assets are tagged; any other id is skipped. Null when the
 * person is not the brand's (so nothing at all is written). A suggestion or an automatic tag becomes a hand tag (which
 * the matcher never changes); a rejected one is tagged again. On-screen times the matcher found are kept.
 */
export async function tagAssets(brandId: string, personId: string, assetIds: readonly string[], addedBy: string | null): Promise<BulkTagResult | null> {
  if (!(await getPerson(personId, brandId))) return null;
  const ids = await brandAssetIds(brandId, assetIds);
  if (ids.length > 0) {
    await db
      .insert(assetPeople)
      .values(ids.map((assetId) => ({ assetId, personId, addedBy, source: "person" as const, status: "tagged" as const })))
      .onConflictDoUpdate({
        target: [assetPeople.assetId, assetPeople.personId],
        set: { source: "person", status: "tagged", addedBy: sql`coalesce(excluded.added_by, ${assetPeople.addedBy})` },
      });
  }
  return { done: ids.length, skipped: new Set(assetIds).size - ids.length };
}

/**
 * Takes one person off many assets of the brand by hand. The row stays as rejected (hand or automatic alike), so the
 * matcher never adds the person back; it no longer counts anywhere. Null when the person is not the brand's.
 */
export async function untagAssets(brandId: string, personId: string, assetIds: readonly string[]): Promise<BulkTagResult | null> {
  if (!(await getPerson(personId, brandId))) return null;
  const ids = await brandAssetIds(brandId, assetIds);
  if (ids.length > 0) await db.update(assetPeople).set({ status: "rejected" }).where(and(eq(assetPeople.personId, personId), inArray(assetPeople.assetId, ids)));
  return { done: ids.length, skipped: new Set(assetIds).size - ids.length };
}

/** Puts a person on one asset. False when the asset or the person is not the brand's. */
export async function tagAsset(assetId: string, brandId: string, personId: string, addedBy: string | null): Promise<boolean> {
  const result = await tagAssets(brandId, personId, [assetId], addedBy);
  return Boolean(result && result.done === 1);
}

/** Takes a person off one asset. False when the asset or the person is not the brand's. */
export async function untagAsset(assetId: string, brandId: string, personId: string): Promise<boolean> {
  const result = await untagAssets(brandId, personId, [assetId]);
  return Boolean(result && result.done === 1);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A person of the brand named by id or by name (the connector's `person` argument). A name matches exactly (any case)
 * first; failing that, the one person whose name contains it. `ambiguous` lists the candidates when several do.
 */
export async function findPerson(brandId: string, ref: string): Promise<{ person: PersonRow } | { person: null; ambiguous: string[] }> {
  const text = cleanPersonName(ref);
  if (UUID.test(text)) {
    const byId = await getPerson(text, brandId);
    return byId ? { person: byId } : { person: null, ambiguous: [] };
  }
  const all = await db.select().from(brandPeople).where(eq(brandPeople.brandId, brandId));
  const pick = matchPersonName(all, text);
  return pick.length === 1 ? { person: pick[0] } : { person: null, ambiguous: pick.map((p) => p.name) };
}

/** People whose name is `text` (any case), else those whose name contains it. Pure. */
export function matchPersonName<T extends { name: string }>(people: readonly T[], text: string): T[] {
  const want = cleanPersonName(text).toLowerCase();
  if (!want) return [];
  const exact = people.filter((p) => p.name.toLowerCase() === want);
  return exact.length > 0 ? exact : people.filter((p) => p.name.toLowerCase().includes(want));
}
