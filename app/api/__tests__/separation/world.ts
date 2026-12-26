/**
 * Test world for the separation tests: a real (in-memory) Postgres built from the app's schema,
 * holding two workspaces that must never see each other.
 */
import { createRequire } from "node:module";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/lib/db/schema";
import type { Access } from "@/lib/auth/access";
import { buildMediaKey, buildPreviewKey } from "@/lib/storage/keys";

export type TestDb = ReturnType<typeof drizzle<typeof schema>>;

/** Every piece of the victim's text carries this, so a leak shows up in any response. */
export const MARKER = "VICTIMDATA";

export interface Seeded {
  user: Access;
  workspaceId: string;
  brandId: string;
  slug: string;
  icpId: string;
  competitorId: string;
  inspirationId: string;
  keywordId: string;
  connectionId: string;
  bundleId: string;
  briefId: string;
  draftId: string;
  assetId: string;
  /** The library event the asset belongs to ("<label> event", month 2026-05). */
  assetEventId: string;
  /** A person in the brand's footage ("<label> person", Assets > People), tagged in the asset. */
  personId: string;
  /** An extra reference photo of that person (Assets > People). */
  personPhotoId: string;
  postId: string;
  jobId: string;
  campaignId: string;
  adSetId: string;
  adId: string;
  conversationId: string;
  messageId: string;
  /** A ready clip uploaded into the conversation. */
  mediaId: string;
  /** A clip still uploading into the conversation (one 16 MB part). */
  uploadingMediaId: string;
  /** Set by `seedEditorJob`: a finished editor job (done, not yet approved) with one cut. */
  editorJobId?: string;
  /** Set by `seedEditorJob`: that cut's preview video (media kind "preview"). */
  previewMediaId?: string;
  /** Set by `seedEditorJob`: the editor's reply that carries the cut. */
  editorMessageId?: string;
  /** The member's confirmed mobile number (texts from it land in this workspace). */
  phone: string;
  /** Set by `seedInvite`: an open invitation of the workspace (Settings > People), sent long ago. */
  inviteId?: string;
  /** A pending editor-style suggestion for the brand (section "opener"). */
  styleSuggestionId: string;
  /** Set by `seedStyleVersion`: a saved version of the brand's "never" editor-style section. */
  styleVersionId?: string;
  /** Set by `seedCommentReply`: a drafted comment reply waiting on Settings > Comment replies. */
  commentReplyId?: string;
  /** A track in the brand's music library (Settings > Music), titled "<label> track". */
  musicTrackId: string;
  /** Set by `seedReelCut`: a cut uploaded through the connector, waiting on Review and edit (reel_cuts). */
  reelCutId?: string;
  /** Set by `seedCloudReelCut`: a cut uploaded with its shot list by library asset (Edit clips works on the live site). */
  cloudCutId?: string;
  /** Set by `seedCloudReelCut`: the library video (on R2, web copy ready) that cut's shots use. */
  cloudAssetId?: string;
}

/**
 * pglite does not ship pgvector. The tests get a stand-in with the same SQL surface the app uses: a `vector` type that
 * holds pgvector's text form ('[0.1,0.2]'), and the `<=>` cosine-distance operator over it. `vector(512)` in the table
 * DDL is created as plain `vector` (below), and the hnsw index (an optimisation only) is left out. The queries under
 * test (ORDER BY embedding <=> '[..]'::vector, 1 - distance >= threshold) run unchanged and give pgvector's answers.
 */
const VECTOR_STAND_IN = [
  `CREATE DOMAIN vector AS text`,
  `CREATE FUNCTION ce_cosine_distance(a vector, b vector) RETURNS float8 LANGUAGE sql IMMUTABLE AS $$
     SELECT 1 - sum(x * y) / nullif(sqrt(sum(x * x)) * sqrt(sum(y * y)), 0)
     FROM unnest(string_to_array(btrim(a::text, '[]'), ',')::float8[], string_to_array(btrim(b::text, '[]'), ',')::float8[]) AS t(x, y)
   $$`,
  `CREATE OPERATOR <=> (LEFTARG = vector, RIGHTARG = vector, FUNCTION = ce_cosine_distance)`,
];

export async function makeTestDb(): Promise<TestDb> {
  const db = drizzle(new PGlite(), { schema });
  for (const statement of VECTOR_STAND_IN) await db.execute(sql.raw(statement));
  // The CommonJS build: drizzle-kit's ES module build cannot be loaded by the test runner.
  const { pushSchema } = createRequire(import.meta.url)("drizzle-kit/api") as typeof import("drizzle-kit/api");
  const { statementsToExecute } = await pushSchema(schema as unknown as Record<string, unknown>, db as never);
  for (const statement of statementsToExecute) {
    if (/USING hnsw/i.test(statement)) continue;
    await db.execute(sql.raw(statement.replace(/"vector\(\d+\)"|\bvector\(\d+\)/g, "vector")));
  }
  return db;
}

/** One workspace with one of everything. `label` goes into every text field. */
export async function seedWorkspace(db: TestDb, label: string, userId: string): Promise<Seeded> {
  const slug = label.toLowerCase();
  const [ws] = await db.insert(schema.workspaces).values({ name: `${label} workspace` }).returning();
  await db.insert(schema.workspaceMembers).values({ workspaceId: ws.id, userId, role: "owner" });
  await db.insert(schema.workspaceCredentials).values({ workspaceId: ws.id, provider: "anthropic", secret: `${label}-anthropic-key` });
  const [brand] = await db
    .insert(schema.brands)
    .values({ workspaceId: ws.id, name: `${label} brand`, slug, status: "active", description: `${label} description`, voiceFreeform: `${label} voice`, settingsJson: { chatsEnabled: true } })
    .returning();
  const brandId = brand.id;
  const [icp] = await db.insert(schema.icps).values({ brandId, name: `${label} icp` }).returning();
  const [competitor] = await db.insert(schema.competitors).values({ brandId, handle: `${slug}_competitor`, platform: "ig" }).returning();
  const [inspiration] = await db.insert(schema.inspirationAccounts).values({ brandId, handle: `${slug}_inspiration`, platform: "ig" }).returning();
  await db.insert(schema.inspirationReels).values({ brandId, accountId: inspiration.id, igMediaId: `${slug}-reel`, caption: `${label} reel`, permalink: `https://instagram.test/${slug}/reel` });
  const [keyword] = await db.insert(schema.keywords).values({ brandId, term: `${label} keyword` }).returning();
  const [connection] = await db
    .insert(schema.channelConnections)
    .values({ brandId, channel: "instagram", externalAccountId: `${slug}-ig`, accessToken: `${label}-token`, metaJson: { igBusinessId: `${slug}-ig`, adAccountId: `act_${slug}`, accountName: `@${slug}` } })
    .returning();
  await db.insert(schema.cadenceSettings).values({ brandId, channel: "instagram", format: "reel", perWeek: 3 });
  const [bundle] = await db.insert(schema.researchBundles).values({ brandId, llmPatternSummary: `${label} patterns` }).returning();
  const [brief] = await db
    .insert(schema.briefs)
    .values({ brandId, channel: "instagram", format: "reel", icpId: icp.id, researchBundleId: bundle.id, title: `${label} brief`, hook: `${label} hook` })
    .returning();
  const [draft] = await db
    .insert(schema.drafts)
    .values({ briefId: brief.id, brandId, channel: "instagram", format: "reel", caption: `${label} caption`, status: "awaiting_assets" })
    .returning();
  const [assetEvent] = await db.insert(schema.assetEvents).values({ brandId, name: `${label} event`, month: "2026-05", client: `${label} client` }).returning();
  const [asset] = await db
    .insert(schema.assets)
    .values({ brandId, kind: "video", label: `${label} asset`, eventId: assetEvent.id, storageUrl: `https://files.test/${slug}/video.mp4`, thumbnailUrl: `https://files.test/${slug}/thumb.jpg`, mimeType: "video/mp4", sizeBytes: 1000 })
    .returning();
  await db.insert(schema.draftAssets).values({ draftId: draft.id, assetId: asset.id, slotIndex: 0, role: "primary" });
  const [person] = await db.insert(schema.brandPeople).values({ brandId, name: `${label} person`, notes: `${label} notes` }).returning();
  await db.insert(schema.assetPeople).values({ assetId: asset.id, personId: person.id, addedBy: userId });
  const [personPhoto] = await db.insert(schema.brandPeoplePhotos).values({ personId: person.id, photo: `r2://ws/${ws.id}/people/${person.id}/${slug}-extra.jpg` }).returning();
  const [post] = await db
    .insert(schema.posts)
    .values({ draftId: draft.id, brandId, channel: "instagram", status: "published", scheduledFor: new Date("2026-01-01T00:00:00Z"), publishedAt: new Date("2026-01-01T00:00:00Z"), externalPostId: `${slug}-post`, externalUrl: `https://instagram.test/${slug}` })
    .returning();
  await db.insert(schema.analyticsSnapshots).values({ postId: post.id, brandId, reach: 10, likes: 1 });
  await db.insert(schema.brandMetricsSnapshots).values({ brandId, channel: "instagram", followerCount: 100 });
  const [job] = await db.insert(schema.jobs).values({ kind: "research_pull", brandId, status: "failed", attempts: 3, lastError: `${label} job error` }).returning();
  await db.insert(schema.events).values({ entityType: "brand", entityId: brandId, brandId, toStatus: "active", note: `${label} event` });
  const campaignId = `${slug}-campaign`;
  const adSetId = `${slug}-adset`;
  const adId = `${slug}-ad`;
  await db.insert(schema.adCampaigns).values({ id: campaignId, brandId, adAccountId: `act_${slug}`, name: `${label} campaign` });
  await db.insert(schema.adSets).values({ id: adSetId, brandId, adAccountId: `act_${slug}`, campaignId, name: `${label} ad set` });
  await db.insert(schema.ads).values({ id: adId, brandId, adAccountId: `act_${slug}`, adsetId: adSetId, campaignId, name: `${label} ad` });
  await db.insert(schema.adInsights).values({ brandId, adAccountId: `act_${slug}`, adId, adsetId: adSetId, campaignId, day: "2026-01-01", spend: "5" });
  const [conversation] = await db
    .insert(schema.conversations)
    .values({ workspaceId: ws.id, brandId, kind: "reel", status: "open", startedVia: "sms", startedBy: userId })
    .returning();
  const [message] = await db
    .insert(schema.conversationMessages)
    .values({ conversationId: conversation.id, direction: "in", channel: "sms", body: `${label} message`, authorUserId: userId, providerMessageId: `SM${slug}` })
    .returning();
  const clip = (id: string, status: "ready" | "uploading") => ({
    id,
    workspaceId: ws.id,
    brandId,
    conversationId: conversation.id,
    kind: "raw" as const,
    r2Key: buildMediaKey({ workspaceId: ws.id, conversationId: conversation.id, filename: `${label} clip.mov`, id }),
    filename: `${label} clip.mov`,
    contentType: "video/quicktime",
    sizeBytes: 2000,
    status,
    uploadId: status === "uploading" ? `${slug}-upload-id` : null,
    uploadedBy: userId,
  });
  const [media] = await db.insert(schema.mediaObjects).values(clip(crypto.randomUUID(), "ready")).returning();
  const [uploading] = await db.insert(schema.mediaObjects).values(clip(crypto.randomUUID(), "uploading")).returning();
  // A distinct, deterministic number per user (…000a -> +15550000010).
  const phone = `+1555${String(parseInt(userId.slice(-4), 16)).padStart(7, "0")}`;
  await db.insert(schema.memberPhones).values({ userId, phoneE164: phone, verifiedAt: new Date("2026-01-01T00:00:00Z") });
  await db.insert(schema.memberPhoneBrands).values({ userId, brandId });
  // A pending editor-style suggestion (Settings > Editor style). No saved style, so jobs run on the defaults.
  const [styleSuggestion] = await db
    .insert(schema.editorStyleSuggestions)
    .values({ workspaceId: ws.id, brandId, section: "opener", change: `${label} keep hooks short`, reason: `${label} asked twice`, source: "changes", conversationId: conversation.id })
    .returning();
  // One track in the brand's music library (so the brand is never seeded from the platform library).
  const [track] = await db
    .insert(schema.musicTracks)
    .values({ workspaceId: ws.id, brandId, title: `${label} track`, r2Key: `music/library/uploads/${brandId}/${slug}-track.mp3`, seconds: 90, source: "upload" })
    .returning();
  return {
    styleSuggestionId: styleSuggestion.id,
    musicTrackId: track.id,
    user: { userId, email: `${slug}@example.test`, role: "user", status: "active", flags: [] },
    workspaceId: ws.id,
    brandId,
    slug,
    icpId: icp.id,
    competitorId: competitor.id,
    inspirationId: inspiration.id,
    keywordId: keyword.id,
    connectionId: connection.id,
    bundleId: bundle.id,
    briefId: brief.id,
    draftId: draft.id,
    assetId: asset.id,
    assetEventId: assetEvent.id,
    personId: person.id,
    personPhotoId: personPhoto.id,
    postId: post.id,
    jobId: job.id,
    campaignId,
    adSetId,
    adId,
    conversationId: conversation.id,
    messageId: message.id,
    mediaId: media.id,
    uploadingMediaId: uploading.id,
    phone,
  };
}

/** Every row of every table, as text, for "nothing changed" checks. */
export async function snapshot(db: TestDb): Promise<Record<string, string>> {
  const tables = (await db.execute(sql`select tablename from pg_tables where schemaname = 'public' order by tablename`)).rows as Array<{ tablename: string }>;
  const out: Record<string, string> = {};
  for (const { tablename } of tables) {
    const rows = (await db.execute(sql`select coalesce(json_agg(t order by t::text), '[]'::json)::text as rows from ${sql.identifier(tablename)} t`)).rows as Array<{ rows: string }>;
    out[tablename] = rows[0].rows;
  }
  return out;
}

/** Names of the tables in the test database. */
export async function tableNames(db: TestDb): Promise<string[]> {
  const rows = (await db.execute(sql`select tablename from pg_tables where schemaname = 'public' order by tablename`)).rows as Array<{ tablename: string }>;
  return rows.map((r) => r.tablename);
}

/**
 * One saved version of the "never" editor-style section, for the restore attack. Not part of `seedWorkspace`:
 * a saved style changes what the editor sends, which other tests count on being the defaults.
 */
export async function seedStyleVersion(db: TestDb, s: Seeded, label: string): Promise<string> {
  const [row] = await db
    .insert(schema.editorStyleVersions)
    .values({ workspaceId: s.workspaceId, brandId: s.brandId, section: "never", value: { picks: { rules: [`${label} never say this`] }, notes: "" }, note: `${label} saved note`, createdBy: s.user.userId })
    .returning();
  s.styleVersionId = row.id;
  return row.id;
}

/** A drafted reply to a comment (Settings > Comment replies). Sets `commentReplyId`. */
export async function seedCommentReply(db: TestDb, s: Seeded, label: string): Promise<string> {
  const [row] = await db
    .insert(schema.instagramCommentReplies)
    .values({ brandId: s.brandId, igAccountId: `${s.slug}-ig`, commentId: `${s.slug}-comment`, commentText: `${label} comment`, replyText: `${label} reply`, commentAt: new Date("2026-01-01T00:00:00Z"), status: "drafted" })
    .returning();
  s.commentReplyId = row.id;
  return row.id;
}

/** Every string that identifies the victim: their ids and the marker in their text. */
export function victimStrings(victim: Seeded): string[] {
  const ids = Object.entries(victim)
    .filter(([key, value]) => typeof value === "string" && key !== "slug")
    .map(([, value]) => value as string);
  return [MARKER, MARKER.toLowerCase(), ...ids];
}

/**
 * A finished editor job in the seeded conversation: one cut whose preview is a media row of kind
 * "preview", and the editor's reply carrying it. Sets (and returns) the editor fields on `s`.
 */
export async function seedEditorJob(db: TestDb, s: Seeded, label: string): Promise<Required<Pick<Seeded, "editorJobId" | "previewMediaId" | "editorMessageId">>> {
  const editorJobId = crypto.randomUUID();
  const previewKey = buildPreviewKey({ workspaceId: s.workspaceId, conversationId: s.conversationId, jobId: editorJobId, filename: `${label} cut.mp4` });
  const [preview] = await db
    .insert(schema.mediaObjects)
    .values({ workspaceId: s.workspaceId, brandId: s.brandId, conversationId: s.conversationId, kind: "preview", r2Key: previewKey, filename: `${label} cut.mp4`, contentType: "video/mp4", sizeBytes: 1000, status: "ready", uploadedBy: s.user.userId })
    .returning();
  await db.insert(schema.editorJobs).values({
    id: editorJobId,
    workspaceId: s.workspaceId,
    conversationId: s.conversationId,
    brandId: s.brandId,
    kind: "first_cut",
    status: "done",
    triggerMessageId: s.messageId,
    request: `${label} request`,
    model: "claude-opus-5-5",
    manifest: {
      cuts: [
        {
          id: "cut-1",
          title: `${label} cut`,
          seconds: 15,
          mode: "music",
          preview: { key: previewKey, mediaId: preview.id },
          edl: [{ mediaId: s.mediaId, in: 0, dur: 5, speed: 1, cropX: null }],
          hookOptions: [`${label} hook option`],
          caption: `${label} cut caption`,
          script: null,
          coverAt: 1,
        },
      ],
    },
    usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, costUsd: 1.42, turns: 3, seconds: 60 },
    costUsd: "1.420000",
    startedAt: new Date("2026-01-01T00:00:00Z"),
    finishedAt: new Date("2026-01-01T00:05:00Z"),
  });
  const [editorMessage] = await db
    .insert(schema.conversationMessages)
    .values({ conversationId: s.conversationId, direction: "out", channel: "sms", body: `${label} here is your cut`, editorJobId })
    .returning();
  const ids = { editorJobId, previewMediaId: preview.id, editorMessageId: editorMessage.id };
  Object.assign(s, ids);
  return ids;
}

/**
 * A content partner in `owner`'s workspace, limited to one brand there ("Partner allowed", no
 * marker in its text). `own`, when given, is the partner's own workspace (seeded first, so it is
 * their home, as for someone who signed in before being added). Returns the allowed brand.
 */
export async function seedRestrictedStaff(db: TestDb, owner: Seeded, userId: string): Promise<{ allowedBrandId: string; user: Access }> {
  const [allowed] = await db
    .insert(schema.brands)
    .values({ workspaceId: owner.workspaceId, name: "Partner allowed brand", slug: "partner-allowed", status: "active", description: "Partner allowed description", settingsJson: { chatsEnabled: true } })
    .returning();
  await db.insert(schema.workspaceMembers).values({ workspaceId: owner.workspaceId, userId, role: "staff", brandIds: [allowed.id] });
  return { allowedBrandId: allowed.id, user: { userId, email: "partner@example.test", role: "user", status: "active", flags: [] } };
}

/**
 * A cut uploaded through the connector for the Reels review pipeline (a `reel_cuts` row, version 1, waiting on
 * Review and edit), with its file counted by a media row. `stage` puts it further along. Sets `reelCutId`.
 */
export async function seedReelCut(db: TestDb, s: Seeded, label: string, stage: "cut_review" | "final_review" = "cut_review"): Promise<string> {
  const id = crypto.randomUUID();
  const key = `ws/${s.workspaceId}/reels/${id}/v1-${crypto.randomUUID()}.mp4`;
  const [media] = await db
    .insert(schema.mediaObjects)
    .values({ workspaceId: s.workspaceId, brandId: s.brandId, kind: "preview", r2Key: key, filename: `${label}-cut-v1.mp4`, contentType: "video/mp4", sizeBytes: 3000, status: "ready", uploadedBy: s.user.userId })
    .returning({ id: schema.mediaObjects.id });
  await db.insert(schema.reelCuts).values({
    id,
    workspaceId: s.workspaceId,
    brandId: s.brandId,
    job: `${s.slug}-job`,
    cutId: "cut-1",
    version: 1,
    status: "ready",
    uploadedBy: s.user.userId,
    cut: { id: "cut-1", title: `${label} uploaded cut`, seconds: 20, mode: "music", stage, preview: key, final: key, hook: "", hookBurned: "", caption: `${label} uploaded caption`, coverAt: 1, mediaId: media.id },
  });
  s.reelCutId = id;
  return id;
}

/** An open invitation of `s`'s workspace for an address that has no account, sent long ago (so resending is allowed). Sets `inviteId`. */
export async function seedInvite(db: TestDb, s: Seeded): Promise<string> {
  const [invite] = await db
    .insert(schema.workspaceInvites)
    .values({ workspaceId: s.workspaceId, email: `${s.slug}-invitee@example.test`, brandIds: [s.brandId], invitedBy: s.user.userId, createdAt: new Date("2026-01-01T00:00:00Z"), lastSentAt: new Date("2026-01-01T00:00:00Z") })
    .returning({ id: schema.workspaceInvites.id });
  s.inviteId = invite.id;
  return invite.id;
}

/**
 * A cut uploaded with its shots by library asset id (`cut.clips`): one library video of the brand on R2 (20 s, web copy
 * ready, thumbnail at an https link) and a second reel_cuts row whose two shots use it. Sets `cloudCutId` and
 * `cloudAssetId`.
 */
export async function seedCloudReelCut(db: TestDb, s: Seeded, label: string): Promise<{ cutId: string; assetId: string }> {
  const assetId = crypto.randomUUID();
  await db.insert(schema.assets).values({
    id: assetId,
    brandId: s.brandId,
    kind: "video",
    label: `${label} library clip`,
    storageUrl: `r2://ws/${s.workspaceId}/library/${assetId}-clip.mov`,
    thumbnailUrl: `https://files.test/${s.slug}/library-thumb.jpg`,
    durationSec: 20,
    mimeType: "video/quicktime",
    sizeBytes: 1000,
    webCopyStatus: "ready",
    webCopyKey: `ws/${s.workspaceId}/webcopy/${assetId}.mp4`,
  });
  const id = crypto.randomUUID();
  const key = `ws/${s.workspaceId}/reels/${id}/v1-${crypto.randomUUID()}.mp4`;
  const [media] = await db
    .insert(schema.mediaObjects)
    .values({ workspaceId: s.workspaceId, brandId: s.brandId, kind: "preview", r2Key: key, filename: `${label}-cloud-v1.mp4`, contentType: "video/mp4", sizeBytes: 3000, status: "ready", uploadedBy: s.user.userId })
    .returning({ id: schema.mediaObjects.id });
  await db.insert(schema.reelCuts).values({
    id,
    workspaceId: s.workspaceId,
    brandId: s.brandId,
    job: `${s.slug}-job`,
    cutId: "cut-cloud",
    version: 1,
    status: "ready",
    uploadedBy: s.user.userId,
    cut: {
      id: "cut-cloud", title: `${label} cloud cut`, seconds: 6, mode: "music", stage: "cut_review", preview: key, final: key, hook: "", hookBurned: "", caption: `${label} cloud caption`, coverAt: 1, mediaId: media.id,
      clips: { list: [{ assetId, in: 0, dur: 3, speed: 1 }, { assetId, in: 5, dur: 3, speed: 1, sound: true }] },
    },
  });
  s.cloudCutId = id;
  s.cloudAssetId = assetId;
  return { cutId: id, assetId };
}
