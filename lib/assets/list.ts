/**
 * The faceted listing behind GET /api/assets: filters, text search, sort, one page of rows, and (on request)
 * the counts a filter sidebar needs. Every query is for one brand; the route has already checked access.
 * Assets join to their event (asset_events), which holds the event's name, month, client, type and usage rights.
 */
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db, rowsOf } from "@/lib/db";
import { assetEvents, assetPeople, assets, brandPeople, draftAssets } from "@/lib/db/schema";
import type { PanelConfig, TagVocabulary } from "./tag-vocabulary";
import type { ListAssetsQuery } from "./types";
import { FINISHED_SECTION_VALUE, POSTED_SOURCE } from "./posted";
import { assetColumns, type AssetData } from "./columns";

/**
 * The query as the lists read it. `semanticIds` is the meaning-based half of a search (lib/assets/semantic.ts): the ids of
 * the assets nearest in meaning to the search words, best first, already inside every other filter. With it, the
 * search matches "the keywords OR one of these ids"; without it, the keywords alone (today's behaviour).
 */
export type ListQuery = ListAssetsQuery & { semanticIds?: readonly string[] | null };

/** The keyword half of a search: the title, the AI's sentence, the event or its client, or any tag (e.g. "crowd", "pouring"). */
export function keywordSql(search: string): SQL {
  const like = `%${escapeLike(search)}%`;
  return sql`(${assets.label} ILIKE ${like} OR ${assets.description} ILIKE ${like} OR ${assetEvents.name} ILIKE ${like} OR ${assetEvents.client} ILIKE ${like} OR EXISTS (SELECT 1 FROM unnest(${assets.tags}) t WHERE t ILIKE ${like}))`;
}

/** Which filter a facet ignores, so choosing a value does not hide its siblings. */
type Facet = "kind" | "event" | "usability" | "tag" | "client" | "eventType" | "orientation" | "source" | "section" | "finished" | "rights" | "picked" | "needsTagging" | "person";

/** The asset is tagged with this person (Assets > People; suggestions and rejected tags do not count). The person's brand is the asset's: tags are only ever made that way. */
export const taggedWithSql = (personId: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${assetPeople} WHERE ${assetPeople.assetId} = ${assets.id} AND ${assetPeople.personId} = ${personId} AND ${assetPeople.status} = 'tagged')`;

/** `%` and `_` in the person's text match themselves. */
export const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const textArray = (values: readonly string[]): SQL => sql`ARRAY[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::text[]`;
const startOfDay = (d: string): string => `${d}T00:00:00.000Z`;
const dayAfter = (d: string): string => new Date(Date.parse(startOfDay(d)) + 86_400_000).toISOString();

/** Posted: synced from a published Instagram post. Derived from the source, never stored as a section. */
export const postedSql = (): SQL => sql`(${assets.source} = ${POSTED_SOURCE})`;
/** Finished: section finished_edits, and never a Posted asset (even if one carries that section). */
export const finishedSql = (): SQL => sql`(${assets.section} = ${FINISHED_SECTION_VALUE} AND ${assets.source} <> ${POSTED_SOURCE})`;

/**
 * "Needs review": tagging failed, or it finished with no AI tags. Logos, graphics and Instagram imports (status null) and
 * assets still tagging (pending) are never in it. Finished videos are tagged like any other and can be in it; Posted assets are never tagged by the AI, so never in it. A tagged asset from before the AI's tags were recorded (no aiTags) is not in it.
 */
export const needsReviewSql = (): SQL =>
  sql`(${assets.source} <> 'imported_from_post' AND (${assets.describeStatus} = 'failed' OR (${assets.describeStatus} = 'done' AND jsonb_typeof(${assets.aiJson}->'aiTags') = 'array' AND jsonb_array_length(CASE WHEN jsonb_typeof(${assets.aiJson}->'aiTags') = 'array' THEN ${assets.aiJson}->'aiTags' ELSE '[]'::jsonb END) = 0)))`;

export function buildConditions(q: ListQuery, skip?: Facet): SQL[] {
  const conds: SQL[] = [eq(assets.brandId, q.brandId)];
  const on = (facet: Facet) => skip !== facet;
  if (q.archived === "false") conds.push(eq(assets.archived, false));
  else if (q.archived === "true") conds.push(eq(assets.archived, true));
  if (q.kind && on("kind")) conds.push(eq(assets.kind, q.kind));
  if (q.tag.length > 0 && on("tag")) conds.push(sql`${assets.tags} @> ${textArray(q.tag)}`);
  if (q.event.length > 0 && on("event")) conds.push(inArray(assetEvents.name, q.event));
  if (q.assetId.length > 0) conds.push(inArray(assets.id, q.assetId));
  if (q.eventId.length > 0 && on("event")) conds.push(inArray(assets.eventId, q.eventId));
  if (q.person.length > 0 && on("person")) for (const id of new Set(q.person)) conds.push(taggedWithSql(id));
  if (q.month.length > 0 && on("event")) conds.push(inArray(assetEvents.month, q.month));
  if (q.client.length > 0 && on("client")) conds.push(inArray(assetEvents.client, q.client));
  if (q.eventType.length > 0 && on("eventType")) conds.push(inArray(assetEvents.eventType, q.eventType));
  if (q.orientation.length > 0 && on("orientation")) conds.push(inArray(assets.orientation, q.orientation));
  if (q.source.length > 0 && on("source")) conds.push(inArray(assets.captureSource, q.source));
  if (q.section.length > 0 && on("section")) conds.push(inArray(assets.section, q.section));
  // Finished videos and Posted assets are libraries of their own: left out by default (Needs review is the one view that shows finished videos without ticking Finished), and the only things shown when
  // ticked (both ticked = either). Naming a section explicitly still reaches finished_edits, but never Posted assets.
  if (on("finished")) {
    const fin = q.finished === "true";
    const post = q.posted === "true";
    if (fin && post) conds.push(sql`(${finishedSql()} OR ${postedSql()})`);
    else if (fin) conds.push(finishedSql());
    else if (post) conds.push(postedSql());
    else {
      conds.push(sql`NOT ${postedSql()}`);
      // Needs review shows finished videos too: one whose tagging failed (no frames on Vercel) would otherwise be out of sight.
      if (q.section.length === 0 && q.needsTagging !== "true") conds.push(sql`NOT ${finishedSql()}`);
    }
  }
  if (q.rights.length > 0 && on("rights")) {
    const set = q.rights.filter((r) => r !== "unset");
    // "unset" = the asset has no event, or its event has no usage rights yet.
    if (set.length > 0 && q.rights.includes("unset")) conds.push(sql`(${inArray(assetEvents.usageRights, set)} OR ${assetEvents.usageRights} IS NULL)`);
    else if (set.length > 0) conds.push(inArray(assetEvents.usageRights, set));
    else conds.push(sql`${assetEvents.usageRights} IS NULL`);
  }
  if (q.picked === "true" && on("picked")) conds.push(sql`${assets.pickedAt} IS NOT NULL`);
  // Assets that need review are left out of the library by default (null status, e.g. logos and imports, is never among them).
  if (on("needsTagging")) conds.push(q.needsTagging === "true" ? needsReviewSql() : sql`NOT coalesce(${needsReviewSql()}, false)`);
  if (q.capturedFrom) conds.push(sql`${assets.capturedAt} >= ${startOfDay(q.capturedFrom)}::timestamptz`);
  if (q.capturedTo) conds.push(sql`${assets.capturedAt} < ${dayAfter(q.capturedTo)}::timestamptz`);
  if (q.usability.length > 0 && on("usability")) {
    const statuses = q.usability.filter((u) => u !== "untagged");
    const untagged = q.usability.includes("untagged");
    if (statuses.length > 0 && untagged) conds.push(sql`(${inArray(assets.usabilityStatus, statuses)} OR ${assets.usabilityStatus} IS NULL)`);
    else if (statuses.length > 0) conds.push(inArray(assets.usabilityStatus, statuses));
    else conds.push(sql`${assets.usabilityStatus} IS NULL`);
  }
  if (q.minScore) conds.push(sql`${assets.usabilityScore} >= ${q.minScore}`);
  if (q.search) {
    const keyword = keywordSql(q.search);
    conds.push(q.semanticIds?.length ? sql`(${keyword} OR ${inArray(assets.id, [...q.semanticIds])})` : keyword);
  }
  if (q.pending === "true") conds.push(sql`${assets.id} NOT IN (SELECT ${draftAssets.assetId} FROM ${draftAssets})`);
  return conds;
}

export function orderFor(sort: ListAssetsQuery["sort"]): SQL[] {
  switch (sort) {
    case "oldest":
      return [asc(assets.createdAt), asc(assets.id)];
    case "score":
      return [sql`${assets.usabilityScore} DESC NULLS LAST`, desc(assets.createdAt), desc(assets.id)];
    case "captured":
      return [sql`${assets.capturedAt} DESC NULLS LAST`, desc(assets.createdAt), desc(assets.id)];
    case "event":
      return [sql`${assetEvents.month} DESC NULLS LAST`, sql`${assetEvents.name} ASC NULLS LAST`, sql`${assets.sourcePath} ASC NULLS LAST`, desc(assets.createdAt), desc(assets.id)];
    default:
      return [desc(assets.createdAt), desc(assets.id)];
  }
}

/** The event facts an asset row carries (null fields when it has no event). */
export interface AssetEventFields {
  eventName: string | null;
  eventMonth: string | null;
  eventDate: string | null;
  client: string | null;
  eventType: string | null;
  usageRights: string | null;
}

export type AssetListRow = AssetData & AssetEventFields & {
  /** Present while searching: a keyword match ("exact") or one found by meaning only ("similar"). */
  match?: "exact" | "similar";
};

export const eventFields = (e: typeof assetEvents.$inferSelect | null): AssetEventFields => ({
  eventName: e?.name ?? null,
  eventMonth: e?.month ?? null,
  eventDate: e?.eventDate ?? null,
  client: e?.client ?? null,
  eventType: e?.eventType ?? null,
  usageRights: e?.usageRights ?? null,
});

/** The order of a search that has meaning-based matches: keyword matches first (in the chosen sort), then the rest by closeness. */
function hybridOrder(q: ListQuery, keyword: SQL): SQL[] {
  const ids = sql`ARRAY[${sql.join((q.semanticIds ?? []).map((id) => sql`${id}`), sql`, `)}]::uuid[]`;
  return [sql`${keyword} DESC`, sql`CASE WHEN ${keyword} THEN NULL ELSE array_position(${ids}, ${assets.id}) END ASC NULLS FIRST`, ...orderFor(q.sort)];
}

/** One page of assets, each with its event's facts flattened onto it (eventName, eventMonth, client, ...). Never carries the vector. */
export async function listPage(q: ListQuery): Promise<AssetListRow[]> {
  const hybrid = Boolean(q.search && q.semanticIds?.length);
  const keyword = q.search ? sql<boolean>`coalesce(${keywordSql(q.search)}, false)` : null;
  const rows = await db
    .select({ asset: assetColumns, event: assetEvents, exact: keyword ?? sql<boolean>`true` })
    .from(assets)
    .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
    .where(and(...buildConditions(q)))
    .orderBy(...(hybrid && keyword ? hybridOrder(q, keyword) : orderFor(q.sort)))
    .limit(q.limit)
    .offset(q.offset);
  return rows.map((r) => ({ ...r.asset, ...eventFields(r.event), ...(q.search ? { match: r.exact ? ("exact" as const) : ("similar" as const) } : {}) }));
}

/** One asset of a brand with its event's facts, or null. */
export async function getAssetRow(id: string, brandId: string): Promise<AssetListRow | null> {
  const [r] = await db
    .select({ asset: assetColumns, event: assetEvents })
    .from(assets)
    .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
    .where(and(eq(assets.id, id), eq(assets.brandId, brandId)))
    .limit(1);
  return r ? { ...r.asset, ...eventFields(r.event) } : null;
}

export async function countAssets(q: ListQuery): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(assets)
    .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
    .where(and(...buildConditions(q)));
  return Number(row?.n ?? 0);
}

export interface Count {
  value: string;
  count: number;
}

/** The option lists of the panel: one entry per value, with the number of assets that have it. */
export interface FacetLists {
  kinds: Count[];
  events: Array<{ id: string; name: string; month: string | null; client: string | null; eventType: string | null; usageRights: string | null; count: number }>;
  /** People of the brand tagged in the matching assets, A to Z (a person tagged in none is left out). */
  people: Array<{ id: string; name: string; count: number }>;
  usability: Count[];
  /** Counts of the brand's fixed-list tags only (never an event name or a month, which have their own filters). */
  tags: Count[];
  /** The same counts under the list's group headings, in the list's order; tags with no assets and empty groups are left out. */
  tagGroups: Array<{ group: string; tags: Count[] }>;
  clients: Count[];
  eventTypes: Count[];
  orientations: Count[];
  sources: Count[];
  /** Usage rights of the asset's event; "unset" covers events without rights and assets without an event. */
  rights: Count[];
}

export interface Facets extends FacetLists {
  /**
   * Which options exist in the brand's whole library (no filter but the view mode: archived, pending, needs review), so the panel
   * can keep every group and option on screen while filters narrow the counts above. Its counts are the unfiltered ones.
   */
  available: FacetLists;
  /** How many of the matching assets a person has picked. */
  picked: number;
  /** How many finished videos match the other filters: the "Finished videos" row shows this even at 0. */
  finished: number;
  /** How many posted assets match the other filters: the "Posted" row shows this even at 0. */
  posted: number;
  /** How many assets (of the other filters) need review: the "Needs review" row shows only when this is above 0. */
  needsTagging: number;
  /** The brand's filter panel changes; null for the standard panel. */
  panel: PanelConfig | null;
}

const TOP_TAGS = 60;
const counts = (rows: Array<{ value: string | null; count: number }>): Count[] => rows.flatMap((r) => (r.value ? [{ value: r.value, count: Number(r.count) }] : []));

/** True when nothing narrows the library beyond the view mode (archived, pending, needs review). */
export function isUnfiltered(q: ListQuery): boolean {
  return !q.kind && q.assetId.length + q.tag.length + q.event.length + q.eventId.length + q.person.length + q.month.length + q.client.length + q.eventType.length + q.orientation.length + q.source.length + q.section.length + q.rights.length + q.usability.length === 0
    && q.picked !== "true" && !q.capturedFrom && !q.capturedTo && !q.minScore && !q.search;
}

/** The query with every filter removed, leaving the view mode. */
export function unfilteredQuery(q: ListQuery): ListQuery {
  return { ...q, semanticIds: undefined, kind: undefined, assetId: [], tag: [], event: [], eventId: [], person: [], month: [], client: [], eventType: [], orientation: [], source: [], section: [], rights: [], usability: [], picked: "false", capturedFrom: undefined, capturedTo: undefined, minScore: undefined, search: undefined };
}

/** The option lists, each counted with every filter except its own. */
async function facetLists(q: ListQuery, vocabulary?: TagVocabulary): Promise<FacetLists> {
  const where = (skip: Facet) => and(...buildConditions(q, skip));
  const n = sql<number>`count(*)::int`;
  const group = <C extends SQL | typeof assets.kind>(value: C, skip: Facet) =>
    db
      .select({ value: value as SQL<string | null>, count: n })
      .from(assets)
      .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
      .where(where(skip))
      .groupBy(value as SQL);
  const [kinds, events, usability, tags, clients, eventTypes, orientations, sources, rights, people] = await Promise.all([
    group(assets.kind, "kind"),
    db
      .select({ id: assetEvents.id, name: assetEvents.name, month: assetEvents.month, client: assetEvents.client, eventType: assetEvents.eventType, usageRights: assetEvents.usageRights, count: n })
      .from(assets)
      .innerJoin(assetEvents, eq(assets.eventId, assetEvents.id))
      .where(where("event"))
      .groupBy(assetEvents.id)
      .orderBy(sql`${assetEvents.month} DESC NULLS LAST`, asc(assetEvents.name)),
    group(sql`coalesce(${assets.usabilityStatus}, 'untagged')`, "usability"),
    db.execute(sql`
      SELECT t.tag AS value, count(*)::int AS count
      FROM ${assets} LEFT JOIN ${assetEvents} ON ${assets.eventId} = ${assetEvents.id}
      CROSS JOIN LATERAL unnest(${assets.tags}) AS t(tag)
      WHERE ${where("tag")}${vocabulary ? sql` AND t.tag = ANY(${textArray(vocabulary.terms)})` : sql``}
      GROUP BY t.tag ORDER BY count(*) DESC, t.tag ASC LIMIT ${vocabulary ? 1000 : TOP_TAGS}`),
    group(sql`${assetEvents.client}`, "client"),
    group(sql`${assetEvents.eventType}`, "eventType"),
    group(sql`${assets.orientation}`, "orientation"),
    group(sql`${assets.captureSource}`, "source"),
    group(sql`coalesce(${assetEvents.usageRights}, 'unset')`, "rights"),
    db
      .select({ id: brandPeople.id, name: brandPeople.name, count: n })
      .from(assets)
      .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
      .innerJoin(assetPeople, and(eq(assetPeople.assetId, assets.id), eq(assetPeople.status, "tagged")))
      .innerJoin(brandPeople, and(eq(brandPeople.id, assetPeople.personId), eq(brandPeople.brandId, q.brandId)))
      .where(where("person"))
      .groupBy(brandPeople.id)
      .orderBy(sql`lower(${brandPeople.name})`),
  ]);
  const tagCounts = rowsOf<Count>(tags).map((r) => ({ value: r.value, count: Number(r.count) }));
  const byTerm = new Map(tagCounts.map((t) => [t.value, t.count]));
  const tagGroups = vocabulary
    ? Object.entries(vocabulary.groups)
        .map(([group, terms]) => ({ group, tags: terms.flatMap((value) => ((byTerm.get(value) ?? 0) > 0 ? [{ value, count: byTerm.get(value) as number }] : [])) }))
        .filter((g) => g.tags.length > 0)
    : [];
  return {
    kinds: counts(kinds),
    events: events.map((e) => ({ ...e, count: Number(e.count) })),
    people: people.map((p) => ({ ...p, count: Number(p.count) })),
    usability: counts(usability),
    tags: tagCounts,
    tagGroups,
    clients: counts(clients).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)),
    eventTypes: counts(eventTypes),
    orientations: counts(orientations),
    sources: counts(sources),
    rights: counts(rights),
  };
}

/**
 * Counts for a filter sidebar. Each facet is counted with every filter except its own, so a group's options show what
 * ticking another one would give. `available` lists what exists with no filters at all (one more round of counts, only when filtering).
 */
export async function facetCounts(q: ListQuery, vocabulary?: TagVocabulary): Promise<Facets> {
  const [lists, available, picked, needsTagging, finished, posted] = await Promise.all([
    facetLists(q, vocabulary),
    isUnfiltered(q) ? Promise.resolve(null) : facetLists(unfilteredQuery(q), vocabulary),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(assets)
      .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
      .where(and(...buildConditions({ ...q, picked: "false" }, "picked"), sql`${assets.pickedAt} IS NOT NULL`)),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(assets)
      .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
      .where(and(...buildConditions({ ...q, needsTagging: "true" }, "needsTagging"), needsReviewSql())),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(assets)
      .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
      .where(and(...buildConditions(q, "finished"), finishedSql())),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(assets)
      .leftJoin(assetEvents, eq(assets.eventId, assetEvents.id))
      .where(and(...buildConditions(q, "finished"), postedSql())),
  ]);
  return { ...lists, available: available ?? lists, picked: Number(picked[0]?.n ?? 0), needsTagging: Number(needsTagging[0]?.n ?? 0), finished: Number(finished[0]?.n ?? 0), posted: Number(posted[0]?.n ?? 0), panel: vocabulary?.panel ?? null };
}

/** The query as the route reads it: repeated parameters become arrays, everything else the last value. */
const REPEATED = new Set(["assetId", "tag", "event", "eventId", "person", "month", "usability", "client", "eventType", "orientation", "source", "section", "rights"]);
export function queryObject(params: URLSearchParams): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    out[key] = REPEATED.has(key) ? all.filter((v) => v !== "") : all[all.length - 1];
  }
  return out;
}
