/**
 * A brand's saved Instagram accounts (the "Collab with" search), the accounts an event or person lists, and the
 * suggestions for one cut. Every function takes the brand the caller was checked against and only reads or writes that
 * brand's rows: brands never see each other's accounts.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { assetEvents, assetPeople, assets, brandInstagramAccounts, brandPeople, channelConnections, type InstagramAccountSource } from "@/lib/db/schema";
import { lookupBusinessAccount, type FetchLike } from "@/lib/publishing/business-discovery";
import { buildSuggestions, type CollabSuggestion, type SuggestionEvent, type SuggestionPerson } from "@/lib/publishing/collab-suggestions";
import { cleanUsername, isUsername } from "@/lib/publishing/collaborators";

/** A saved account as the field shows it. */
export interface SavedAccount {
  handle: string;
  displayName: string | null;
  pictureUrl: string | null;
  followers: number | null;
}

export const ACCOUNT_SEARCH_LIMIT = 8;

const view = (r: typeof brandInstagramAccounts.$inferSelect): SavedAccount => ({ handle: r.handle, displayName: r.displayName, pictureUrl: r.pictureUrl, followers: r.followers });

/** Saves usernames for the brand. An account already saved is left exactly as it is (source and profile included). */
export async function saveHandles(brandId: string, handles: readonly string[], source: InstagramAccountSource): Promise<void> {
  const clean = [...new Set(handles.map(cleanUsername).filter(isUsername))];
  if (clean.length === 0) return;
  await db.insert(brandInstagramAccounts).values(clean.map((handle) => ({ brandId, handle, source }))).onConflictDoNothing();
}

/** Makes sure the usernames of the brand's earlier collaborations are saved (source past_collab). One cheap statement. */
export async function seedPastCollabs(brandId: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO brand_instagram_accounts (brand_id, handle, source)
    SELECT DISTINCT ${brandId}::uuid, lower(h.value), 'past_collab'
    FROM reel_cuts c, jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.cut->'collaborators') = 'array' THEN c.cut->'collaborators' ELSE '[]'::jsonb END) AS h(value)
    WHERE c.brand_id = ${brandId}::uuid AND lower(h.value) ~ '^[a-z0-9._]{1,30}$' AND lower(h.value) !~ '(^\\.|\\.$)'
    ON CONFLICT DO NOTHING`);
}

const escapeLike = (s: string): string => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** The brand's saved accounts whose username or display name starts with `q` (a leading "@" ignored); with no `q`, the most recent. */
export async function searchAccounts(brandId: string, q: string, limit = ACCOUNT_SEARCH_LIMIT): Promise<SavedAccount[]> {
  await seedPastCollabs(brandId);
  const term = q.trim().replace(/^@+/, "").toLowerCase().slice(0, 60);
  const where = term
    ? and(eq(brandInstagramAccounts.brandId, brandId), sql`(${brandInstagramAccounts.handle} LIKE ${`${escapeLike(term)}%`} OR lower(coalesce(${brandInstagramAccounts.displayName}, '')) LIKE ${`${escapeLike(term)}%`})`)
    : eq(brandInstagramAccounts.brandId, brandId);
  const rows = await db.select().from(brandInstagramAccounts).where(where).orderBy(term ? brandInstagramAccounts.handle : sql`${brandInstagramAccounts.updatedAt} DESC`).limit(Math.min(Math.max(limit, 1), 20));
  return rows.map(view);
}

/** The saved row for one username, or null. */
export async function getAccount(brandId: string, handle: string): Promise<SavedAccount | null> {
  const [row] = await db.select().from(brandInstagramAccounts).where(and(eq(brandInstagramAccounts.brandId, brandId), eq(brandInstagramAccounts.handle, handle))).limit(1);
  return row ? view(row) : null;
}

/**
 * Looks the username up on Instagram (Business Discovery, through the brand's connected account) and saves what it finds.
 * `found: false` when there is no connection, or the account is personal or missing: the caller can still use the username.
 */
export async function lookupAccount(brandId: string, rawHandle: string, fetchImpl?: FetchLike): Promise<{ found: boolean; account: SavedAccount | null }> {
  const handle = cleanUsername(rawHandle);
  if (!isUsername(handle)) return { found: false, account: null };
  const saved = await getAccount(brandId, handle);
  if (saved?.displayName || saved?.pictureUrl || saved?.followers != null) return { found: true, account: saved };
  const [conn] = await db.select().from(channelConnections).where(and(eq(channelConnections.brandId, brandId), eq(channelConnections.channel, "instagram"))).limit(1);
  if (!conn || conn.status !== "connected") return { found: false, account: saved };
  const igUserId = (conn.metaJson as { igBusinessId?: string } | null)?.igBusinessId ?? conn.externalAccountId;
  if (!igUserId) return { found: false, account: saved };
  const found = await lookupBusinessAccount({ igUserId, accessToken: conn.accessToken, handle }, fetchImpl);
  if (!found) return { found: false, account: saved };
  const now = new Date();
  const [row] = await db
    .insert(brandInstagramAccounts)
    .values({ brandId, handle, displayName: found.displayName, pictureUrl: found.pictureUrl, followers: found.followers, lookedUpAt: now, source: "lookup" })
    .onConflictDoUpdate({
      target: [brandInstagramAccounts.brandId, brandInstagramAccounts.handle],
      set: { displayName: found.displayName, pictureUrl: found.pictureUrl, followers: found.followers, lookedUpAt: now, updatedAt: now },
    })
    .returning();
  return { found: true, account: view(row) };
}

/**
 * The suggestions for a cut: the events its footage came from and the people tagged on it, ordered by lib/publishing/
 * collab-suggestions.ts. `clipCounts` maps an asset id to how many of the cut's clips use it. Only this brand's assets,
 * events and people are read; only `tagged` people count (suggested and rejected are ignored).
 */
export async function loadCutSuggestions(brandId: string, clipCounts: ReadonlyMap<string, number>): Promise<CollabSuggestion[]> {
  const ids = [...clipCounts.keys()];
  if (ids.length === 0) return [];
  const rows = await db
    .select({ id: assets.id, eventId: assets.eventId })
    .from(assets)
    .where(and(eq(assets.brandId, brandId), inArray(assets.id, ids)));
  const perEvent = new Map<string, number>();
  for (const r of rows) if (r.eventId) perEvent.set(r.eventId, (perEvent.get(r.eventId) ?? 0) + (clipCounts.get(r.id) ?? 0));
  const eventRows = perEvent.size
    ? await db.select().from(assetEvents).where(and(eq(assetEvents.brandId, brandId), inArray(assetEvents.id, [...perEvent.keys()])))
    : [];
  const events: SuggestionEvent[] = eventRows.map((e) => ({ name: e.name, client: e.client, instagramHandles: e.instagramHandles, clipCount: perEvent.get(e.id) ?? 0 }));

  const tags = await db
    .select({ assetId: assetPeople.assetId, name: brandPeople.name, handle: brandPeople.instagramHandle, personId: brandPeople.id, seconds: assetPeople.secondsOnScreen })
    .from(assetPeople)
    .innerJoin(brandPeople, eq(brandPeople.id, assetPeople.personId))
    .where(and(eq(brandPeople.brandId, brandId), eq(assetPeople.status, "tagged"), inArray(assetPeople.assetId, rows.map((r) => r.id))));
  const perPerson = new Map<string, SuggestionPerson>();
  for (const t of tags) {
    const p = perPerson.get(t.personId) ?? { name: t.name, instagramHandle: t.handle, clipCount: 0, seconds: 0 };
    p.clipCount += clipCounts.get(t.assetId) ?? 0;
    p.seconds = (p.seconds ?? 0) + (t.seconds ?? 0);
    perPerson.set(t.personId, p);
  }
  return buildSuggestions(events, [...perPerson.values()]);
}
