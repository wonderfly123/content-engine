import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import {
  assetExternalSourceEnum,
  assetKindEnum,
  assetSourceEnum,
  brandStatusEnum,
  briefStatusEnum,
  channelConnectionStatusEnum,
  channelEnum,
  competitorPlatformEnum,
  credentialProviderEnum,
  draftAssetRoleEnum,
  draftStatusEnum,
  eventActorEnum,
  formatEnum,
  jobKindEnum,
  jobStatusEnum,
  keywordStatusEnum,
  postStatusEnum,
  researchBundleStatusEnum,
  workspaceRoleEnum,
  workspaceStatusEnum,
} from "./enums";
import { encryptedText } from "./crypto";
import type {
  AdCampaignRaw,
  AdInsightsRaw,
  AdRaw,
  AdSetRaw,
  AnalyticsRaw,
  AssetAiMeta,
  BrandSettings,
  CarouselSlide,
  ChannelConnectionMeta,
  CompetitorFinding,
  DraftMeta,
  InspirationPostRef,
  JobPayload,
  KeywordFinding,
  Persona,
  ReelScript,
  TrendingHashtag,
  Voice,
  VoiceExample,
} from "./types";

// Re-export enums so consumers can `import { db, schema } from "@/lib/db"`.
export * from "./enums";
// Conversations with the video editor live in their own file (they reach a workspace directly).
export * from "./schema-conversations";
// Media files on private storage (R2) reach their workspace directly too.
export * from "./schema-media";
// The cloud video editor's jobs reach their workspace directly, through their conversation.
export * from "./schema-editor";
// Campaigns: one chat that plans and makes many videos (lib/campaigns).
export * from "./schema-campaigns";
// Cuts uploaded through the connector for the Reels review pipeline (lib/reels/stores/cloud.ts).
export * from "./schema-reels";
// People who appear in a brand's footage, and the assets they are tagged in (lib/assets/people.ts).
export * from "./schema-people";
// Instagram accounts a brand collaborates with ("Collab with" search).
export * from "./schema-instagram";
// Instagram direct messages saved from Meta's webhook (lib/instagram-messages).
export * from "./schema-instagram-messages";
// Instagram comments, mentions and story insights saved from the same webhook.
export * from "./schema-instagram-events";
// Spend on the platform's own Anthropic key for workspaces without one (lib/credentials/platform.ts).
export * from "./schema-usage";
// Nekter Support looking at an organization, and the log of it (lib/auth/support-view.ts).
export * from "./schema-support";
// Library originals replaced by a smaller copy, kept until removed on purpose (lib/library-replace).
export * from "./schema-replace";

const ts = () => timestamp({ withTimezone: true }).defaultNow().notNull();
const tsNullable = () => timestamp({ withTimezone: true });

// =========================================================================
// Accounts: a workspace owns brands; members are signed-in users with a role
// =========================================================================
//
// Separation rule: every other table reaches its workspace through its brand.
// A caller may touch a brand only through a `workspace_members` row
// (see lib/auth/workspace.ts, the single place that check is made).

export const workspaces = pgTable("workspaces", {
  id: uuid().primaryKey().defaultRandom(),
  name: text().notNull(),
  status: workspaceStatusEnum().notNull().default("active"),
  /** Storage allowance in bytes; null means the default (lib/limits/storage.ts). Set by the platform admin. */
  storageLimitBytes: bigint("storage_limit_bytes", { mode: "number" }),
  /** What Claude (the MCP connector) may do here: a level per feature; null means the defaults (lib/mcp/access.ts). */
  mcpAccess: jsonb("mcp_access").$type<Record<string, string>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Supabase auth user id (auth.users.id; the foreign key lives in the database). */
    userId: uuid("user_id").notNull(),
    role: workspaceRoleEnum().notNull().default("organization_admin"),
    /**
     * The brands of this workspace the member may reach; null means every brand. Owners are always
     * null. Enforced in lib/auth/workspace.ts (People in Settings sets it).
     */
    brandIds: uuid("brand_ids").array(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index("workspace_members_user_idx").on(t.userId),
  ],
);

/**
 * An invitation to join a workspace with a role (default editor), for someone who has not signed in yet (lib/auth/invites.ts).
 * The email (lowercased) is the key: when that address signs in with a verified email, the invite is accepted.
 * At most one open invite (neither accepted nor revoked) per workspace and email.
 */
export const workspaceInvites = pgTable(
  "workspace_invites",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Stored trimmed and lowercased. */
    email: text().notNull(),
    /** The brands the person will reach; null means every brand. */
    brandIds: uuid("brand_ids").array(),
    /** The role the person joins with when they accept. */
    role: workspaceRoleEnum().notNull().default("editor"),
    /** Supabase auth user id of the organization admin who invited them. */
    invitedBy: uuid("invited_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    /** When the invitation email was last sent (or attempted); resending waits a minute from here. */
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }).defaultNow().notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("workspace_invites_open_unique")
      .on(t.workspaceId, t.email)
      .where(sql`${t.acceptedAt} is null and ${t.revokedAt} is null`),
    index("workspace_invites_email_idx").on(t.email),
  ],
);

/**
 * What each person's connector (their own Claude) has spent of a shared outside account, so one
 * person cannot use it all up: one row per use (kind "music_search" or "music_download"), counted
 * over a rolling day by lib/mcp/usage.ts. The `events` audit log was not used because its rows carry
 * no user. No foreign key on user_id, like invited_by above.
 */
export const connectorUsage = pgTable(
  "connector_usage",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull(),
    kind: text().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("connector_usage_lookup_idx").on(t.workspaceId, t.userId, t.kind, t.createdAt)],
);

/**
 * Problems a teammate's Claude Code reported through the connector's report_problem tool (setup, upload, ffmpeg,
 * a tool error it could not get past). Read by Nekter Support on Support > Problems (app/api/support/errors).
 * Text is redacted for secrets and home folders before it is stored (lib/mcp/redact.ts). `brand_id` is null when the
 * report named no brand or one the reporter cannot reach. No foreign key on user_id, like connector_usage.
 */
export const editorErrors = pgTable(
  "editor_errors",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id").references(() => brands.id, { onDelete: "set null" }),
    userId: uuid("user_id"),
    /** setup, footage, edit, render, upload, review or other. */
    stage: text().notNull(),
    summary: text().notNull(),
    detail: text(),
    /** Small and structured: tool or command name, exit code, OS. */
    context: jsonb().$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [index("editor_errors_workspace_created_idx").on(t.workspaceId, t.createdAt.desc())],
);

/**
 * Keys a workspace brings for outside services (AI, research). One row per service.
 * The secret is encrypted at rest and only ever read on the server at the moment of use
 * (lib/credentials/store.ts); it is never sent to the browser.
 */
export const workspaceCredentials = pgTable(
  "workspace_credentials",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    provider: credentialProviderEnum().notNull(),
    secret: encryptedText("secret").notNull(),
    /** "ok" or "failing" (set by the hourly check and when the key is saved). */
    status: text().notNull().default("ok"),
    lastCheckedAt: timestamp("last_checked_at", { withTimezone: true }),
    lastCheckError: text("last_check_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.provider] })],
);

// =========================================================================
// Core: brand + brand-scoped configuration
// =========================================================================

export const brands = pgTable(
  "brands",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id),
    name: text().notNull(),
    slug: text().notNull(),
    status: brandStatusEnum().notNull().default("draft"),
    websiteUrl: text("website_url"),
    description: text().notNull().default(""),
    personaJson: jsonb("persona_json").$type<Persona>().notNull().default({}),
    voiceJson: jsonb("voice_json").$type<Voice>().notNull().default({}),
    voiceFreeform: text("voice_freeform").notNull().default(""),
    voiceExamples: jsonb("voice_examples")
      .$type<VoiceExample[]>()
      .notNull()
      .default([]),
    settingsJson: jsonb("settings_json")
      .$type<BrandSettings>()
      .notNull()
      .default({}),
    createdAt: ts(),
    updatedAt: ts(),
  },
  (t) => [
    // Slugs are unique inside a workspace, not across the whole database.
    uniqueIndex("brands_workspace_slug_unique").on(t.workspaceId, t.slug),
    index("brands_workspace_idx").on(t.workspaceId),
  ],
);

export const icps = pgTable("icps", {
  id: uuid().primaryKey().defaultRandom(),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  name: text().notNull(),
  description: text().notNull().default(""),
  painPoints: text("pain_points").array().notNull().default([]),
  whereTheyHangOut: text("where_they_hang_out").notNull().default(""),
  contentTheyEngageWith: text("content_they_engage_with")
    .notNull()
    .default(""),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: ts(),
  updatedAt: ts(),
});

// Not used by the app at present; kept for a possible return of research.
export const competitors = pgTable("competitors", {
  id: uuid().primaryKey().defaultRandom(),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  handle: text().notNull(),
  platform: competitorPlatformEnum().notNull(),
  url: text(),
  notes: text(),
  pullWindowDays: integer("pull_window_days").notNull().default(30),
  lastScrapedAt: tsNullable(),
  createdAt: ts(),
});

// Not used by the app at present; kept for a possible return of research.
export const inspirationAccounts = pgTable("inspiration_accounts", {
  id: uuid().primaryKey().defaultRandom(),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  handle: text().notNull(),
  platform: competitorPlatformEnum().notNull(),
  url: text(),
  notes: text(),
  pullWindowDays: integer("pull_window_days").notNull().default(30),
  lastScrapedAt: tsNullable(),
  createdAt: ts(),
});

// Not used by the app at present; kept for a possible return of research.
export const keywords = pgTable("keywords", {
  id: uuid().primaryKey().defaultRandom(),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  term: text().notNull(),
  status: keywordStatusEnum().notNull().default("active"),
  lastPulledAt: tsNullable(),
  createdAt: ts(),
});

export const channelConnections = pgTable(
  "channel_connections",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    channel: channelEnum().notNull(),
    externalAccountId: text("external_account_id"),
    accessToken: encryptedText("access_token").notNull(),
    refreshToken: encryptedText("refresh_token"),
    tokenExpiresAt: tsNullable(),
    connectedAt: ts(),
    status: channelConnectionStatusEnum().notNull().default("connected"),
    metaJson: jsonb("meta_json")
      .$type<ChannelConnectionMeta>()
      .notNull()
      .default({}),
  },
  (t) => [
    uniqueIndex("channel_connections_brand_channel_unique").on(
      t.brandId,
      t.channel,
    ),
  ],
);

export const cadenceSettings = pgTable(
  "cadence_settings",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    channel: channelEnum().notNull(),
    format: formatEnum().notNull(),
    perWeek: integer("per_week").notNull().default(0),
    enabled: boolean().notNull().default(true),
  },
  (t) => [
    uniqueIndex("cadence_settings_brand_channel_format_unique").on(
      t.brandId,
      t.channel,
      t.format,
    ),
  ],
);

// =========================================================================
// Pipeline: research → briefs → drafts → assets → posts → analytics
// =========================================================================

// Not used by the app at present; kept for a possible return of research.
export const researchBundles = pgTable("research_bundles", {
  id: uuid().primaryKey().defaultRandom(),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  pulledAt: ts(),
  competitorFindingsJson: jsonb("competitor_findings_json")
    .$type<CompetitorFinding[]>()
    .notNull()
    .default([]),
  keywordFindingsJson: jsonb("keyword_findings_json")
    .$type<KeywordFinding[]>()
    .notNull()
    .default([]),
  trendingHashtagsJson: jsonb("trending_hashtags_json")
    .$type<TrendingHashtag[]>()
    .notNull()
    .default([]),
  llmPatternSummary: text("llm_pattern_summary").notNull().default(""),
  status: researchBundleStatusEnum().notNull().default("fresh"),
  errorNotes: text("error_notes"),
});

export const briefs = pgTable("briefs", {
  id: uuid().primaryKey().defaultRandom(),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  channel: channelEnum().notNull(),
  format: formatEnum().notNull(),
  icpId: uuid("icp_id").references(() => icps.id, { onDelete: "set null" }),
  researchBundleId: uuid("research_bundle_id").references(
    () => researchBundles.id,
    { onDelete: "set null" },
  ),
  title: text().notNull(),
  hook: text().notNull().default(""),
  angle: text().notNull().default(""),
  keyMessage: text("key_message").notNull().default(""),
  suggestedHashtags: text("suggested_hashtags").array().notNull().default([]),
  suggestedCta: text("suggested_cta"),
  inspirationPostRefs: jsonb("inspiration_post_refs")
    .$type<InspirationPostRef[]>()
    .notNull()
    .default([]),
  targetPublishDate: date("target_publish_date"),
  status: briefStatusEnum().notNull().default("pending_review"),
  rejectionReason: text("rejection_reason"),
  createdAt: ts(),
  reviewedAt: tsNullable(),
});

export const drafts = pgTable(
  "drafts",
  {
    id: uuid().primaryKey().defaultRandom(),
    briefId: uuid("brief_id")
      .notNull()
      .references(() => briefs.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    channel: channelEnum().notNull(),
    format: formatEnum().notNull(),
    caption: text().notNull().default(""),
    body: text(),
    scriptJson: jsonb("script_json").$type<ReelScript>(),
    slideJson: jsonb("slide_json").$type<CarouselSlide[]>(),
    imagePrompts: jsonb("image_prompts")
      .$type<string[]>()
      .notNull()
      .default([]),
    metaJson: jsonb("meta_json").$type<DraftMeta>().notNull().default({}),
    status: draftStatusEnum().notNull().default("pending_review"),
    rejectionReason: text("rejection_reason"),
    createdAt: ts(),
    reviewedAt: tsNullable(),
  },
  (t) => [uniqueIndex("drafts_brief_unique").on(t.briefId)],
);

/** An event the brand's footage was shot at. Its name and month live here and nowhere else (assets join to it). */
export const assetEvents = pgTable(
  "asset_events",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    name: text().notNull(),
    /** The day, when the footage was shot within a few days of it. */
    eventDate: date("event_date", { mode: "string" }),
    /** "YYYY-MM": the most common month of the footage's capture dates, else from the folder name. */
    month: text(),
    client: text(),
    /** wedding, corporate, brand_activation, festival, conference, private_party, wholesale or other (lib/assets/vocab.ts). */
    eventType: text("event_type"),
    /** public, needs_client_ok or internal_only; null = not set. Humans set it. */
    usageRights: text("usage_rights"),
    notes: text(),
    /** Fields a person has edited; the importer and the AI never overwrite these. */
    editedFields: text("edited_fields").array().notNull().default([]),
    /** Instagram accounts of the event (client first, then venue, planner, partners): clean usernames, no "@". Suggested in "Collab with". */
    instagramHandles: text("instagram_handles").array().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("asset_events_brand_name_unique").on(t.brandId, sql`lower(${t.name})`)],
);

export const assets = pgTable("assets", {
  id: uuid().primaryKey().defaultRandom(),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  kind: assetKindEnum().notNull(),
  label: text().notNull().default(""),
  tags: text().array().notNull().default([]),
  storageUrl: text("storage_url").notNull(),
  thumbnailUrl: text("thumbnail_url"),
  durationSec: integer("duration_sec"),
  width: integer(),
  height: integer(),
  mimeType: text("mime_type"),
  sizeBytes: integer("size_bytes"),
  source: assetSourceEnum().notNull().default("uploaded"),
  notes: text(),
  archived: boolean().notNull().default(false),
  externalSource: assetExternalSourceEnum("external_source"),
  externalId: text("external_id"),
  externalModifiedAt: tsNullable(),
  syncedAt: tsNullable(),
  createdAt: ts(),
  /** The uploaded clip this asset is (chat uploads land here automatically); FK in drizzle/0008. */
  mediaObjectId: uuid("media_object_id"),
  /** One sentence from the AI describing what the clip shows (lib/media/describe.ts). */
  description: text(),
  /** AI description: null (never asked), "pending", "done" or "failed". */
  describeStatus: text("describe_status"),
  /** The frames job in flight; the worker's callback must name it. */
  describeJobId: text("describe_job_id"),
  describeError: text("describe_error"),
  /** The event it was shot at (asset_events): the one source of its name and month. Null for in-app uploads. */
  eventId: uuid("event_id").references((): AnyPgColumn => assetEvents.id, { onDelete: "set null" }),
  /** vertical, horizontal or square, from width and height (rotation applied). */
  orientation: text("orientation"),
  /** When it was shot: wall-clock time as given by the manifest or EXIF, stored as if UTC (no zone shift invented). */
  capturedAt: timestamp("captured_at", { withTimezone: true }),
  /** iphone, pro_camera or unknown. */
  captureSource: text("capture_source"),
  /** events, finished_edits or brand_kit. */
  section: text("section").notNull().default("events"),
  /** A person's star: when they picked it. Separate from the AI's score; re-tagging never touches it. */
  pickedAt: timestamp("picked_at", { withTimezone: true }),
  /** The AI's verdict on using it: usable_marketing, usable_internal, not_usable or needs_review. */
  usabilityStatus: text("usability_status"),
  /** The AI's quality rating, 1 (poor) to 5 (best). */
  usabilityScore: integer("usability_score"),
  /** Bulk import: the file's path inside the folder that was imported; one asset per brand and path. */
  sourcePath: text("source_path"),
  /** When the AI last tagged it. */
  taggedAt: timestamp("tagged_at", { withTimezone: true }),
  /** Everything else the AI said, plus model, tokens and cost (lib/assets/tagging.ts AssetAiMeta). */
  aiJson: jsonb("ai_json").$type<AssetAiMeta>(),
  /** Meaning of the asset's text (lib/assets/embed.ts), 512 numbers from Voyage voyage-3-lite. Never sent to the browser (lib/assets/columns.ts). drizzle/0017. */
  embedding: vector("embedding", { dimensions: 512 }),
  /** Hash of the text that was embedded; a different hash means the vector is stale. */
  embeddedTextHash: text("embedded_text_hash"),
  /**
   * MD5 of the stored file's bytes, lowercase hex (lib/assets/md5.ts). Set for files we hold the bytes of (folder import,
   * browser upload); null for finished videos filed from a cut and Instagram posts. Only a duplicate hint and the
   * "deleted, do not bring back" memory, never a security control. drizzle/0018.
   */
  contentMd5: text("content_md5"),
  /**
   * When the face matcher (scripts/people-backfill.ts) last looked at this asset for the brand's people, whether or not
   * it found anyone. Older than a person's photo_updated_at means it should look again. drizzle/0025.
   */
  peopleMatchedAt: timestamp("people_matched_at", { withTimezone: true }),
  /**
   * A video's small web-playable copy (H.264, long edge 960, keyframe every 15 frames), made by the render container
   * for the Reels clip editor (lib/assets/web-copy.ts). The key is derived from the asset (lib/storage/keys.ts
   * buildWebCopyKey) and never leaves the server (lib/assets/columns.ts keeps these out of responses). drizzle/0028.
   */
  webCopyKey: text("web_copy_key"),
  /** none, pending, ready or failed. */
  webCopyStatus: text("web_copy_status").notNull().default("none"),
  /** The proxy job in flight; the worker's callback must name it. */
  webCopyJobId: text("web_copy_job_id"),
  webCopyRequestedAt: timestamp("web_copy_requested_at", { withTimezone: true }),
  webCopyError: text("web_copy_error"),
  webCopySizeBytes: integer("web_copy_size_bytes"),
  /** What the container reported it spent making the copy (the owner measures real per-job cost). */
  webCopyComputeSeconds: real("web_copy_compute_seconds"),
}, (t) => [
  uniqueIndex("assets_media_object_unique").on(t.mediaObjectId),
  uniqueIndex("assets_describe_job_unique").on(t.describeJobId),
  uniqueIndex("assets_web_copy_job_unique").on(t.webCopyJobId),
  uniqueIndex("assets_brand_source_path_unique").on(t.brandId, t.sourcePath),
  index("assets_brand_event_idx").on(t.brandId, t.eventId),
  index("assets_brand_captured_idx").on(t.brandId, t.capturedAt),
  index("assets_tags_gin_idx").using("gin", t.tags),
  index("assets_brand_content_md5_idx").on(t.brandId, t.contentMd5).where(sql`${t.contentMd5} is not null`),
]);

export const draftAssets = pgTable(
  "draft_assets",
  {
    draftId: uuid("draft_id")
      .notNull()
      .references(() => drafts.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "restrict" }),
    slotIndex: integer("slot_index").notNull(),
    role: draftAssetRoleEnum().notNull().default("primary"),
    addedAt: ts(),
  },
  (t) => [
    primaryKey({ columns: [t.draftId, t.assetId, t.slotIndex] }),
  ],
);

export const posts = pgTable(
  "posts",
  {
    id: uuid().primaryKey().defaultRandom(),
    draftId: uuid("draft_id")
      .notNull()
      .references(() => drafts.id, { onDelete: "restrict" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    channel: channelEnum().notNull(),
    status: postStatusEnum().notNull().default("queued"),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
    publishedAt: tsNullable(),
    externalPostId: text("external_post_id"),
    externalUrl: text("external_url"),
    publishError: text("publish_error"),
    publishAttempts: integer("publish_attempts").notNull().default(0),
    lastErrorAt: tsNullable(),
    externalContainerId: text("external_container_id"),
    createdAt: ts(),
    updatedAt: ts(),
  },
  (t) => [uniqueIndex("posts_draft_unique").on(t.draftId)],
);

export const analyticsSnapshots = pgTable("analytics_snapshots", {
  id: uuid().primaryKey().defaultRandom(),
  postId: uuid("post_id")
    .notNull()
    .references(() => posts.id, { onDelete: "cascade" }),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  pulledAt: ts(),
  reach: integer(),
  impressions: integer(),
  likes: integer(),
  comments: integer(),
  shares: integer(),
  saves: integer(),
  watchTimeSec: integer("watch_time_sec"),
  videoViews: integer("video_views"),
  profileVisits: integer("profile_visits"),
  followsFromPost: integer("follows_from_post"),
  opens: integer(),
  clicks: integer(),
  pageviews: integer(),
  dwellSec: integer("dwell_sec"),
  rawJson: jsonb("raw_json").$type<AnalyticsRaw>().notNull().default({}),
});

export const brandMetricsSnapshots = pgTable("brand_metrics_snapshots", {
  id: uuid().primaryKey().defaultRandom(),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  channel: channelEnum().notNull(),
  pulledAt: ts(),
  followerCount: integer("follower_count"),
  followingCount: integer("following_count"),
  totalPosts: integer("total_posts"),
  rawJson: jsonb("raw_json").$type<AnalyticsRaw>().notNull().default({}),
});

// =========================================================================
// Support: jobs queue + audit events
// =========================================================================

export const jobs = pgTable("jobs", {
  id: uuid().primaryKey().defaultRandom(),
  kind: jobKindEnum().notNull(),
  brandId: uuid("brand_id")
    .notNull()
    .references(() => brands.id, { onDelete: "cascade" }),
  payloadJson: jsonb("payload_json").$type<JobPayload>().notNull().default({}),
  scheduledFor: timestamp("scheduled_for", { withTimezone: true })
    .notNull()
    .defaultNow(),
  startedAt: tsNullable(),
  completedAt: tsNullable(),
  status: jobStatusEnum().notNull().default("queued"),
  attempts: integer().notNull().default(0),
  lastError: text("last_error"),
});

export const events = pgTable("events", {
  id: uuid().primaryKey().defaultRandom(),
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  /** The brand the entity belongs to, so the audit log separates by workspace like everything else. */
  brandId: uuid("brand_id").references(() => brands.id, { onDelete: "cascade" }),
  fromStatus: text("from_status"),
  toStatus: text("to_status"),
  actor: eventActorEnum().notNull().default("system"),
  note: text(),
  at: ts(),
});

// =========================================================================
// Paid: Meta Marketing API — campaign / adset / ad metadata + insights
// =========================================================================
//
// Identity model:
//   - campaign / adset / ad ids are Meta's own string ids (NOT uuids). We store
//     them as TEXT primary keys so upserts are trivial and idempotent.
//   - ad_account_id is the "act_…" string. We do NOT make it a FK because a
//     single ad account can be shared across brands (e.g. Business Manager).
//     Instead we tag every row with brand_id derived from the channel_connection
//     that ingested it; if the same ad account is later wired to a second brand,
//     the next ingest just rewrites the brand_id (single-user assumption).

export const adCampaigns = pgTable(
  "ad_campaigns",
  {
    id: text().primaryKey(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    adAccountId: text("ad_account_id").notNull(),
    name: text().notNull().default(""),
    /** ODAX values for new campaigns (OUTCOME_*); legacy values on historical rows. */
    objective: text(),
    /** What the advertiser set: ACTIVE / PAUSED / DELETED / ARCHIVED. */
    status: text(),
    /** Actual delivery state incl. IN_PROCESS / WITH_ISSUES / PENDING_REVIEW etc. */
    effectiveStatus: text("effective_status"),
    buyingType: text("buying_type"),
    /** Normalized to major currency units (dollars) — see lib/pipelines/ads.ts. */
    dailyBudget: numeric("daily_budget"),
    lifetimeBudget: numeric("lifetime_budget"),
    startTime: tsNullable(),
    stopTime: tsNullable(),
    rawJson: jsonb("raw_json").$type<AdCampaignRaw>().notNull().default({}),
    refreshedAt: ts(),
  },
  (t) => [index("ad_campaigns_brand_idx").on(t.brandId)],
);

export const adSets = pgTable(
  "ad_sets",
  {
    id: text().primaryKey(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    adAccountId: text("ad_account_id").notNull(),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => adCampaigns.id, { onDelete: "cascade" }),
    name: text().notNull().default(""),
    status: text(),
    effectiveStatus: text("effective_status"),
    optimizationGoal: text("optimization_goal"),
    billingEvent: text("billing_event"),
    /** Normalized to major currency units (dollars). */
    dailyBudget: numeric("daily_budget"),
    lifetimeBudget: numeric("lifetime_budget"),
    startTime: tsNullable(),
    endTime: tsNullable(),
    rawJson: jsonb("raw_json").$type<AdSetRaw>().notNull().default({}),
    refreshedAt: ts(),
  },
  (t) => [
    index("ad_sets_brand_idx").on(t.brandId),
    index("ad_sets_campaign_idx").on(t.campaignId),
  ],
);

export const ads = pgTable(
  "ads",
  {
    id: text().primaryKey(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    adAccountId: text("ad_account_id").notNull(),
    adsetId: text("adset_id")
      .notNull()
      .references(() => adSets.id, { onDelete: "cascade" }),
    campaignId: text("campaign_id")
      .notNull()
      .references(() => adCampaigns.id, { onDelete: "cascade" }),
    name: text().notNull().default(""),
    status: text(),
    effectiveStatus: text("effective_status"),
    creativeId: text("creative_id"),
    /**
     * For FB Page boosted posts: `{page_id}_{fb_post_id}` — matches
     * `posts.external_post_id` directly (FB join is free).
     *
     * For IG boosted posts: a Page-side dark-post id `{page_id}_{dark_post_id}`,
     * NOT the IG media id. To join IG ads to organic IG posts, parse the
     * shortcode out of `instagramPermalinkUrl` and match against the
     * permalink stored on the source IG post.
     */
    effectiveObjectStoryId: text("effective_object_story_id"),
    instagramPermalinkUrl: text("instagram_permalink_url"),
    creativeThumbnailUrl: text("creative_thumbnail_url"),
    creativeBody: text("creative_body"),
    rawJson: jsonb("raw_json").$type<AdRaw>().notNull().default({}),
    refreshedAt: ts(),
  },
  (t) => [
    index("ads_brand_idx").on(t.brandId),
    index("ads_adset_idx").on(t.adsetId),
    index("ads_eosi_idx").on(t.effectiveObjectStoryId),
    index("ads_ig_permalink_idx").on(t.instagramPermalinkUrl),
  ],
);

/**
 * Daily ad-level insights. Time series — UPSERT per (ad_id, day) so re-runs
 * of the cron over the trailing window are idempotent.
 *
 * `spend`, `ctr`, `cpc`, `cpm`, `cpp`, `frequency` are returned as strings by
 * Meta — we store as numeric to preserve precision and avoid float drift.
 */
export const adInsights = pgTable(
  "ad_insights",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    adAccountId: text("ad_account_id").notNull(),
    adId: text("ad_id")
      .notNull()
      .references(() => ads.id, { onDelete: "cascade" }),
    adsetId: text("adset_id").notNull(),
    campaignId: text("campaign_id").notNull(),
    day: date().notNull(),
    spend: numeric(),
    impressions: integer(),
    reach: integer(),
    frequency: numeric(),
    clicks: integer(),
    uniqueClicks: integer("unique_clicks"),
    inlineLinkClicks: integer("inline_link_clicks"),
    outboundClicks: integer("outbound_clicks"),
    ctr: numeric(),
    cpc: numeric(),
    cpm: numeric(),
    cpp: numeric(),
    pulledAt: ts(),
    rawJson: jsonb("raw_json").$type<AdInsightsRaw>().notNull().default({}),
  },
  (t) => [
    uniqueIndex("ad_insights_ad_day_unique").on(t.adId, t.day),
    index("ad_insights_brand_day_idx").on(t.brandId, t.day),
    index("ad_insights_account_day_idx").on(t.adAccountId, t.day),
  ],
);
// Per-brand editor style and its suggested tweaks (Settings > Editor style, lib/editor/style-*).
export * from "./schema-style";
