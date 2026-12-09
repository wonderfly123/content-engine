/**
 * Events of the Assets library: the one place their facts live. An asset points at its event (assets.event_id);
 * the event's name and month are read through that link, so renaming an event renames it for every asset.
 * The one denormalised copy is the event name and month at the head of each asset's `tags` (so tag search and
 * the tag facet find them); every change to an event, and every move of an asset between events, goes through
 * this file and rewrites those tags in the same transaction.
 *
 * Facts a person edited are listed in `edited_fields`; the importer and the AI only ever fill empty, unedited ones.
 */
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { assetEvents, assets } from "@/lib/db/schema";
import { MAX_EVENT_HANDLES, parseHandles } from "@/lib/publishing/collab-suggestions";
import { eventTypeValues, usageRightsValues } from "./vocab";

export type EventRow = typeof assetEvents.$inferSelect;

const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "not a real date");

/** Instagram usernames of an event, cleaned and checked (the server never trusts the client's cleaning). Order is kept: the client's account first. */
const handlesField = z.array(z.string().max(80)).max(MAX_EVENT_HANDLES * 3).transform((list, ctx) => {
  const r = parseHandles(list);
  if (!r.ok) {
    ctx.addIssue({ code: "custom", message: r.problem });
    return z.NEVER;
  }
  return r.handles;
});

/** PATCH /api/assets/events/[id]. Null clears a fact. */
export const updateEventSchema = z
  .object({
    name: z.string().trim().min(1).max(160),
    eventDate: day.nullable(),
    month: month.nullable(),
    client: z.string().trim().min(1).max(160).nullable(),
    eventType: z.enum(eventTypeValues).nullable(),
    usageRights: z.enum(usageRightsValues).nullable(),
    notes: z.string().max(4000).nullable(),
    instagramHandles: handlesField,
  })
  .partial()
  .strict();
export type UpdateEvent = z.infer<typeof updateEventSchema>;

export const listEventsQuerySchema = z.object({ brandId: z.string().uuid() });

export class EventNameTakenError extends Error {
  constructor() {
    super("Another event of this brand already has that name.");
    this.name = "EventNameTakenError";
  }
}

/** The event facts, as the API shows them. */
export interface EventView {
  id: string;
  name: string;
  eventDate: string | null;
  month: string | null;
  client: string | null;
  eventType: string | null;
  usageRights: string | null;
  notes: string | null;
  instagramHandles: string[];
  editedFields: string[];
  createdAt: Date;
  updatedAt: Date;
}

export const viewEvent = (e: EventRow): EventView => ({
  id: e.id,
  name: e.name,
  eventDate: e.eventDate,
  month: e.month,
  client: e.client,
  eventType: e.eventType,
  usageRights: e.usageRights,
  notes: e.notes,
  instagramHandles: e.instagramHandles ?? [],
  editedFields: e.editedFields,
  createdAt: e.createdAt,
  updatedAt: e.updatedAt,
});

/** The tags with the old event name and month taken out and the new ones put first. Pure. */
export function withEventTags(tags: readonly string[], oldEvent: { name: string; month: string | null } | null, next: { name: string; month: string | null } | null): string[] {
  const drop = new Set<string>();
  if (oldEvent) {
    drop.add(oldEvent.name);
    if (oldEvent.month) drop.add(oldEvent.month);
  }
  const rest = tags.filter((t) => !drop.has(t));
  const lead = next ? [next.name, ...(next.month ? [next.month] : [])] : [];
  return [...lead, ...rest.filter((t) => !lead.includes(t))].slice(0, 20);
}

/** Events of a brand with their (non-archived) asset counts, newest month first. */
export async function listEvents(brandId: string): Promise<Array<EventView & { assetCount: number }>> {
  const rows = await db
    .select({ event: assetEvents, assetCount: sql<number>`count(${assets.id})::int` })
    .from(assetEvents)
    .leftJoin(assets, and(eq(assets.eventId, assetEvents.id), eq(assets.archived, false)))
    .where(eq(assetEvents.brandId, brandId))
    .groupBy(assetEvents.id)
    .orderBy(sql`${assetEvents.month} DESC NULLS LAST`, asc(assetEvents.name));
  return rows.map((r) => ({ ...viewEvent(r.event), assetCount: Number(r.assetCount) }));
}

/** An event by name (case-insensitive) in a brand, or null. */
export async function findEventByName(brandId: string, name: string): Promise<EventRow | null> {
  const [row] = await db
    .select()
    .from(assetEvents)
    .where(and(eq(assetEvents.brandId, brandId), sql`lower(${assetEvents.name}) = lower(${name})`))
    .limit(1);
  return row ?? null;
}

/**
 * The event of that name, made if it does not exist yet. `created` tells the caller it is new (the importer then
 * asks the AI for its client and type). Never changes an existing event.
 */
export async function ensureEvent(brandId: string, facts: { name: string; month?: string | null; eventDate?: string | null }): Promise<{ event: EventRow; created: boolean }> {
  const name = facts.name.trim();
  const inserted = await db
    .insert(assetEvents)
    .values({ brandId, name, month: facts.month ?? null, eventDate: facts.eventDate ?? null })
    .onConflictDoNothing()
    .returning();
  if (inserted[0]) return { event: inserted[0], created: true };
  const existing = await findEventByName(brandId, name);
  if (!existing) throw new Error("The event could not be created.");
  return { event: existing, created: false };
}

/**
 * Facts a PERSON gave when making an event (the upload form): set at once and marked as edited, so the AI's client/type
 * guess never overwrites them. Month follows the date when only the date is given. Only for an event just created.
 */
export async function setEventFactsByPerson(eventId: string, facts: { client?: string | null; eventType?: string | null; eventDate?: string | null }): Promise<void> {
  const set: Partial<typeof assetEvents.$inferInsert> = {};
  const edited: string[] = [];
  if (facts.client) (set.client = facts.client), edited.push("client");
  if (facts.eventType) (set.eventType = facts.eventType), edited.push("eventType");
  if (facts.eventDate) (set.eventDate = facts.eventDate), (set.month = facts.eventDate.slice(0, 7)), edited.push("eventDate", "month");
  if (edited.length === 0) return;
  const [e] = await db.select({ f: assetEvents.editedFields }).from(assetEvents).where(eq(assetEvents.id, eventId)).limit(1);
  await db.update(assetEvents).set({ ...set, editedFields: [...new Set([...(e?.f ?? []), ...edited])], updatedAt: new Date() }).where(eq(assetEvents.id, eventId));
}

/**
 * Fills an event's empty, unedited facts (client, type; month and date too). Never overwrites a value, and
 * never one a person edited.
 */
export async function fillEventFacts(eventId: string, facts: Partial<Pick<EventRow, "client" | "eventType" | "month" | "eventDate">>): Promise<void> {
  const [e] = await db.select().from(assetEvents).where(eq(assetEvents.id, eventId)).limit(1);
  if (!e) return;
  const set: Partial<typeof assetEvents.$inferInsert> = {};
  for (const key of ["client", "eventType", "month", "eventDate"] as const) {
    const value = facts[key];
    if (value != null && e[key] == null && !e.editedFields.includes(key)) set[key] = value;
  }
  if (Object.keys(set).length > 0) await db.update(assetEvents).set({ ...set, updatedAt: new Date() }).where(eq(assetEvents.id, eventId));
}

/**
 * A person's edit of an event. Marks the fields as edited, and when the name or month changed, rewrites them in the
 * tags of every asset of the event, in the same transaction. Null when the event is not this brand's.
 */
export async function updateEvent(eventId: string, brandId: string, patch: UpdateEvent): Promise<EventRow | null> {
  return db.transaction(async (tx) => {
    const [old] = await tx.select().from(assetEvents).where(and(eq(assetEvents.id, eventId), eq(assetEvents.brandId, brandId))).limit(1);
    if (!old) return null;
    if (patch.name !== undefined && patch.name.toLowerCase() !== old.name.toLowerCase()) {
      const [clash] = await tx
        .select({ id: assetEvents.id })
        .from(assetEvents)
        .where(and(eq(assetEvents.brandId, brandId), ne(assetEvents.id, eventId), sql`lower(${assetEvents.name}) = lower(${patch.name})`))
        .limit(1);
      if (clash) throw new EventNameTakenError();
    }
    const set: Partial<typeof assetEvents.$inferInsert> = { updatedAt: new Date() };
    const edited = new Set(old.editedFields);
    for (const key of Object.keys(patch) as Array<keyof UpdateEvent>) {
      (set as Record<string, unknown>)[key] = patch[key];
      edited.add(key);
    }
    set.editedFields = [...edited];
    const [row] = await tx.update(assetEvents).set(set).where(eq(assetEvents.id, eventId)).returning();
    if (row.name !== old.name || row.month !== old.month) {
      const members = await tx.select({ id: assets.id, tags: assets.tags }).from(assets).where(eq(assets.eventId, eventId));
      for (const m of members) {
        await tx.update(assets).set({ tags: withEventTags(m.tags, old, row) }).where(eq(assets.id, m.id));
      }
    }
    return row;
  });
}

/**
 * Moves one asset to the event of that name (made if new), or off any event when `name` is null, and fixes its
 * leading tags. `month` only fills a new event's month, or an existing event's empty one: a change of an existing
 * event's month goes through updateEvent. Returns the event now linked (null when none).
 */
export async function assignAssetEvent(assetId: string, brandId: string, name: string | null, month?: string | null): Promise<EventRow | null> {
  return db.transaction(async (tx) => {
    const [asset] = await tx.select({ tags: assets.tags, eventId: assets.eventId }).from(assets).where(and(eq(assets.id, assetId), eq(assets.brandId, brandId))).limit(1);
    if (!asset) return null;
    const [old] = asset.eventId ? await tx.select().from(assetEvents).where(eq(assetEvents.id, asset.eventId)).limit(1) : [];
    let next: EventRow | null = null;
    if (name) {
      const [found] = await tx.select().from(assetEvents).where(and(eq(assetEvents.brandId, brandId), sql`lower(${assetEvents.name}) = lower(${name})`)).limit(1);
      next = found ?? (await tx.insert(assetEvents).values({ brandId, name, month: month ?? null }).returning())[0];
      if (found && month && !found.month) {
        [next] = await tx.update(assetEvents).set({ month, updatedAt: new Date() }).where(eq(assetEvents.id, found.id)).returning();
      }
    }
    await tx
      .update(assets)
      .set({ eventId: next?.id ?? null, tags: withEventTags(asset.tags, old ?? null, next) })
      .where(eq(assets.id, assetId));
    return next;
  });
}

/**
 * Deletes an event. Its assets are never deleted: each is detached (event_id null) and loses the event's name and month
 * from the head of its tags (withEventTags with no next event); every other tag stays. One transaction.
 * Null when the event is not this brand's.
 */
export async function deleteEvent(eventId: string, brandId: string): Promise<{ assetsDetached: number } | null> {
  return db.transaction(async (tx) => {
    const [old] = await tx.select().from(assetEvents).where(and(eq(assetEvents.id, eventId), eq(assetEvents.brandId, brandId))).limit(1);
    if (!old) return null;
    const members = await tx.select({ id: assets.id, tags: assets.tags }).from(assets).where(and(eq(assets.eventId, eventId), eq(assets.brandId, brandId)));
    for (const m of members) {
      await tx.update(assets).set({ eventId: null, tags: withEventTags(m.tags, old, null) }).where(eq(assets.id, m.id));
    }
    await tx.delete(assetEvents).where(eq(assetEvents.id, eventId));
    return { assetsDetached: members.length };
  });
}
