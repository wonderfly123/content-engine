/**
 * Strongly-typed JSON shapes for jsonb columns.
 * Kept narrow; widen as the app evolves.
 */


import type { AppColors } from "../brands/app-colors";
import type { StoredCommentReplySettings } from "../comment-replies/types";

// ---- brands.persona_json --------------------------------------------------
export interface Persona {
  mission?: string;
  audienceSummary?: string;
  archetype?: string;
  pointOfView?: string;
  traits?: string[];
}

// ---- brands.voice_json ----------------------------------------------------
export interface VoiceToneSliders {
  /** -100 (formal) ↔ +100 (casual) */
  formality?: number;
  /** -100 (serious) ↔ +100 (playful) */
  playfulness?: number;
  /** -100 (reserved) ↔ +100 (bold) */
  boldness?: number;
  /** -100 (technical) ↔ +100 (accessible) */
  accessibility?: number;
}

export type EmojiPolicy = "none" | "sparse" | "frequent";
export type HashtagStyle = "none" | "minimal" | "moderate" | "heavy";

/** A real place, product, offer or name the editor may mention, with where it was found. */
export interface BrandFact {
  fact: string;
  /** The page it came from, "captions", "your description", or "added by you". */
  source?: string;
}

export interface Voice {
  toneSliders?: VoiceToneSliders;
  emojiPolicy?: EmojiPolicy;
  hashtagStyle?: HashtagStyle;
  readingLevel?: string;
  bannedWords?: string[];
  signaturePhrases?: string[];
  /** Brand facts set up in onboarding; the editor may use these and must not invent others. */
  facts?: BrandFact[];
}

// ---- brands.voice_examples ------------------------------------------------
export interface VoiceExample {
  channel?: string;
  caption: string;
  notes?: string;
}

// ---- brands.settings_json -------------------------------------------------
export interface BrandSettings {
  llmProvider?: {
    default?: string;
    overrides?: Record<string, string>;
  };
  patterns?: unknown; // computed nightly; loose shape for now
  /** How long raw clips are kept after their video is finished (lib/media/retention.ts). Absent = platform value. */
  rawClipRetention?: "after_post" | "1d" | "7d" | "30d" | "forever";
  /** Chats (the conversational video editor) for this brand. Absent = off; only Nekter Support changes it (lib/brands/chats.ts). */
  chatsEnabled?: boolean;
  /** Folder-import paths of assets deleted for good; the importer does not bring them back (lib/assets/import-skip.ts). Newest last, at most 20,000. */
  importSkipPaths?: string[];
  /** MD5s (lib/assets/md5.ts) of the contents of assets deleted for good; hints only (lib/assets/import-skip.ts). Newest last, at most 20,000. */
  importSkipHashes?: string[];
  /** The brand's default colour for opening text and captions (a palette name, lib/reels/text-style.ts). Absent = yellow. */
  textColor?: string;
  /** The brand's own accent colours in the app, not in videos (lib/brands/app-colors.ts). Absent = Nekter's regular colours. */
  appColors?: AppColors;
  /** Comment replies: whether Nekter answers Instagram comments for this brand, and how (lib/comment-replies/settings.ts). Absent = off. */
  commentReplies?: StoredCommentReplySettings;
  [key: string]: unknown;
}

// ---- channel_connections.meta_json ---------------------------------------
export interface ConnectedAdAccount {
  /** Meta ad account id, "act_" prefixed (e.g. "act_123456…"). */
  id: string;
  name: string;
  currency?: string;
  /** Meta numeric account_status (1=ACTIVE, 2=DISABLED, 3=UNSETTLED, …). */
  accountStatus?: number;
  businessId?: string;
  businessName?: string;
}

export interface ChannelConnectionMeta {
  fbPageId?: string;
  igBusinessId?: string;
  scopes?: string[];
  /** Currently-selected ad account for this brand (read-only paid insights). */
  adAccountId?: string; // "act_…"
  adAccountName?: string;
  adAccountCurrency?: string;
  adAccountBusinessId?: string;
  /** All ad accounts visible to the granting user at the time of OAuth. */
  adAccounts?: ConnectedAdAccount[];
  [key: string]: unknown;
}

// ---- ads: campaign / adset / ad metadata + insights ----------------------
export type AdCampaignRaw = Record<string, unknown>;
export type AdSetRaw = Record<string, unknown>;
export type AdRaw = Record<string, unknown>;
export type AdInsightsRaw = Record<string, unknown>;

// ---- research_bundles -----------------------------------------------------
export interface CompetitorFinding {
  competitorId: string;
  handle: string;
  topPosts: Array<{
    externalUrl: string;
    engagement?: number;
    caption?: string;
    publishedAt?: string;
  }>;
}

export interface KeywordFinding {
  keywordId: string;
  term: string;
  results: Array<{
    title: string;
    url: string;
    snippet?: string;
    rank: number;
  }>;
}

export interface TrendingHashtag {
  tag: string;
  frequency: number;
  weightedEngagement: number;
}

// ---- briefs ---------------------------------------------------------------
export interface InspirationPostRef {
  competitorId?: string;
  inspirationId?: string;
  externalUrl: string;
  why?: string;
}

// ---- drafts ---------------------------------------------------------------
export interface ReelShot {
  index: number;
  durationSec: number;
  onScreenText?: string;
  bRollNotes?: string;
  voiceover?: string;
}

export interface ReelScript {
  hook?: string;
  hookScore?: number;
  targetDurationSec?: number;
  shots: ReelShot[];
  coverImagePrompt?: string;
}

export interface CarouselSlide {
  index: number;
  copy: string;
  imagePrompt: string;
  styleHint?: string;
}

export interface DraftMeta {
  title?: string;
  subject?: string;
  [key: string]: unknown;
}

// ---- jobs -----------------------------------------------------------------
export type JobPayload = Record<string, unknown>;

// ---- analytics_snapshots.raw_json ----------------------------------------
export type AnalyticsRaw = Record<string, unknown>;


// ---- assets.ai_json -------------------------------------------------------
/** What the AI said about a library asset, beyond the columns it fills (lib/assets/tagging.ts). */
export interface AssetAiMeta {
  /** Schema marker, so a later change of shape is detectable. */
  v: 1;
  model: string;
  inputTokens: number;
  outputTokens: number;
  /** Estimated cost of tagging this asset in US dollars (all attempts). */
  costUsd: number;
  /** Where the AI looked: one photo, a contact sheet of video frames, or frames sent one by one. */
  looked: "photo" | "sheet";
  /** Which instructions and tag list made this tagging (lib/assets/tag-prompt.ts tagVersion); a re-tag skips what is current. */
  promptVersion?: string;
  /** What the AI itself wrote, kept so a re-tag overwrites only fields a person has not edited since. */
  title?: string;
  caption?: string;
  aiTags?: string[];
  /** Tags a person chose on purpose (even ones the AI also gave): a re-tag keeps them. */
  userTags?: string[];
  /** Shot attributes (shotType, motion, setting, people, timeOfDay) a person set by hand: a re-tag keeps their values. */
  editedFields?: string[];
  usabilityStatus?: string;
  usabilityScore?: number;
  /** When a failure of this asset was put in an error email (lib/assets/tagging-alerts.ts); absent = not yet reported. */
  alertedAt?: string;
  /** Terms the AI says the tag list is missing; never stored in `tags`. */
  suggestedTags?: string[];
  shotType?: string | null;
  motion?: string | null;
  setting?: string | null;
  people?: string | null;
  timeOfDay?: string | null;
  facesVisible?: "true" | "false" | "partial" | "unknown";
  useCases?: string[];
  usabilityBreakdown?: { sharpness: number; exposure: number; composition: number; brandSuitability: number };
  agentNotes?: string;
  /** Finished videos only (lib/assets/finished.ts): the cut this is and the library clips it was made from. Such an asset has no AI fields. */
  finishedFrom?: { key: string; origin: "cloud" | "local"; sourceAssetIds?: string[]; clipCount?: number; jobId?: string; cutId?: string; conversationId?: string; draftId?: string };
  /** Set when the model's answer needed corrections (values outside the vocabulary were dropped). */
  validationNotes?: string;
}
