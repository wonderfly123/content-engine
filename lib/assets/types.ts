import { z } from "zod";
import { assetKindValues, draftAssetRoleValues } from "@/lib/db/enums";
import { MOTIONS, PEOPLE, SETTINGS, SHOT_TYPES, TIMES_OF_DAY } from "./attributes";
import { captureSourceValues, eventTypeValues, orientationValues, sectionValues, usageRightsValues } from "./vocab";

export const assetKindSchema = z.enum(assetKindValues);
export const draftAssetRoleSchema = z.enum(draftAssetRoleValues);

// ---------------------------------------------------------------------------
// POST /api/assets/upload-url
// ---------------------------------------------------------------------------
export const uploadUrlRequestSchema = z.object({
  brandId: z.string().uuid(),
  kind: assetKindSchema,
  filename: z.string().min(1).max(256),
  contentType: z.string().min(1).max(128),
});
export type UploadUrlRequest = z.infer<typeof uploadUrlRequestSchema>;

export const uploadUrlResponseSchema = z.object({
  url: z.string().url(),
  blobUrl: z.string().url(),
  pathname: z.string(),
  token: z.string().optional(),
});
export type UploadUrlResponse = z.infer<typeof uploadUrlResponseSchema>;

// ---------------------------------------------------------------------------
// POST /api/assets
// ---------------------------------------------------------------------------
export const createAssetRequestSchema = z.object({
  brandId: z.string().uuid(),
  draftId: z.string().uuid().optional(),
  blobUrl: z.string().url(),
  kind: assetKindSchema,
  slotIndex: z.number().int().min(0).max(9).optional(),
  role: draftAssetRoleSchema.optional(),
  label: z.string().max(256).optional().default(""),
  tags: z.array(z.string().min(1).max(64)).max(32).optional().default([]),
  mimeType: z.string().optional(),
  sizeBytes: z.number().int().nonnegative().optional(),
});
export type CreateAssetRequest = z.infer<typeof createAssetRequestSchema>;

// ---------------------------------------------------------------------------
// GET /api/assets (query)
// ---------------------------------------------------------------------------
/** Values that may repeat in the query (`?tag=a&tag=b`); a single value is also accepted. */
const many = <T extends z.ZodTypeAny>(item: T) =>
  z.preprocess((v) => (typeof v === "string" ? [v] : v), z.array(item).max(50)).optional().default([]) as z.ZodDefault<z.ZodOptional<z.ZodEffects<z.ZodArray<T>, T["_output"][], unknown>>>;

export const assetSortValues = ["newest", "oldest", "score", "event", "captured"] as const;
export const usabilityFilterValues = ["usable_marketing", "usable_internal", "not_usable", "needs_review", "untagged"] as const;

export const listAssetsQuerySchema = z.object({
  brandId: z.string().uuid(),
  kind: assetKindSchema.optional(),
  /** Every tag given must be on the asset (AND). */
  tag: many(z.string().min(1).max(64)),
  /** Any event name given (exact, as shown in the facets). */
  event: many(z.string().min(1).max(160)),
  /** Only these assets (a finished video's source clips). */
  assetId: many(z.string().uuid()),
  /** Any event id given (the ids in the events facet). */
  eventId: many(z.string().uuid()),
  /** People of the brand (Assets > People) by id: every person given must be tagged in the asset (AND). */
  person: many(z.string().uuid()),
  /** Any client given (exact, as shown in the clients facet). */
  client: many(z.string().min(1).max(160)),
  eventType: many(z.enum(eventTypeValues)),
  orientation: many(z.enum(orientationValues)),
  /** Capture source: iphone, pro_camera or unknown. */
  source: many(z.enum(captureSourceValues)),
  section: many(z.enum(sectionValues)),
  /** "true" (or "1") = only finished videos (section finished_edits). By default they are left out, so the library shows what to cut from. */
  finished: z.preprocess((v) => (v === "1" ? "true" : v === "0" ? "false" : v), z.union([z.literal("true"), z.literal("false")]).optional().default("false")),
  /** "true" (or "1") = only posted assets (synced from published Instagram posts). By default they are left out. With finished: either. */
  posted: z.preprocess((v) => (v === "1" ? "true" : v === "0" ? "false" : v), z.union([z.literal("true"), z.literal("false")]).optional().default("false")),
  /** Usage rights of the event; "unset" = not decided yet (or no event). */
  rights: many(z.enum([...usageRightsValues, "unset"])),
  /** "true" = only the ones a person picked (starred). */
  picked: z.union([z.literal("true"), z.literal("false")]).optional().default("false"),
  /** "true" (or "1") = only the assets whose AI tagging failed. By default those are left out of the library. */
  needsTagging: z.preprocess((v) => (v === "1" ? "true" : v === "0" ? "false" : v), z.union([z.literal("true"), z.literal("false")]).optional().default("false")),
  /** Captured on or after this day (YYYY-MM-DD). */
  capturedFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Captured on or before this day (YYYY-MM-DD). */
  capturedTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Any event month given, "YYYY-MM". */
  month: many(z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/)),
  /** Any usability status given; "untagged" means the AI has not rated it yet. */
  usability: many(z.enum(usabilityFilterValues)),
  /** At least this usability score (1 to 5). */
  minScore: z.coerce.number().int().min(1).max(5).optional(),
  /** Text over title, description, event name and tags. */
  search: z.string().trim().max(200).optional(),
  archived: z
    .union([z.literal("true"), z.literal("false"), z.literal("all")])
    .optional()
    .default("false"),
  pending: z
    .union([z.literal("true"), z.literal("false")])
    .optional()
    .default("false"),
  sort: z.enum(assetSortValues).optional().default("newest"),
  limit: z.coerce.number().int().min(1).max(500).optional().default(200),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional().default(0),
  /** "true" adds facet counts (kinds, events, usability, top tags) for the current filters. */
  facets: z.union([z.literal("true"), z.literal("false")]).optional().default("false"),
});
export type ListAssetsQuery = z.infer<typeof listAssetsQuerySchema>;

// ---------------------------------------------------------------------------
// PATCH /api/assets/[id]
// ---------------------------------------------------------------------------
/** What a person may set by hand on the usability verdict (the AI's "untagged" is just null). */
export const usabilityStatusValues = ["usable_marketing", "usable_internal", "not_usable", "needs_review"] as const;

export const updateAssetRequestSchema = z.object({
  label: z.string().max(256).optional(),
  /** The description (what the clip shows); null clears it. */
  description: z.string().max(2000).nullable().optional(),
  tags: z.array(z.string().min(1).max(64)).max(32).optional(),
  archived: z.boolean().optional(),
  notes: z.string().optional(),
  /** null clears the verdict (the asset shows as untagged again). */
  usabilityStatus: z.enum(usabilityStatusValues).nullable().optional(),
  usabilityScore: z.number().int().min(1).max(5).nullable().optional(),
  eventName: z.string().trim().min(1).max(160).nullable().optional(),
  eventMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/).nullable().optional(),
  /** true stars it (sets picked_at to now), false un-stars it. A person's choice, separate from the AI's score. */
  picked: z.boolean().optional(),
  /** How it was shot, from the same lists the AI answers with; null = not set. Also changes the matching tag. */
  shotType: z.enum(SHOT_TYPES).nullable().optional(),
  motion: z.enum(MOTIONS).nullable().optional(),
  setting: z.enum(SETTINGS).nullable().optional(),
  people: z.enum(PEOPLE).nullable().optional(),
  timeOfDay: z.enum(TIMES_OF_DAY).nullable().optional(),
  /** What it was shot on: "unknown" is "Not set". */
  captureSource: z.enum(captureSourceValues).optional(),
  section: z.enum(sectionValues).optional(),
});
export type UpdateAssetRequest = z.infer<typeof updateAssetRequestSchema>;

// ---------------------------------------------------------------------------
// Validation result types
// ---------------------------------------------------------------------------
export interface ValidationError {
  code: string;
  expected: string;
  actual: string;
  message: string;
}

export interface ValidationOk {
  ok: true;
  metadata: AssetMetadata;
}

export interface ValidationFail {
  ok: false;
  error: ValidationError;
  metadata?: Partial<AssetMetadata>;
}

export type ValidationResult = ValidationOk | ValidationFail;

export interface AssetMetadata {
  width?: number;
  height?: number;
  durationSec?: number;
  sizeBytes: number;
  mimeType: string;
  hasAudio?: boolean;
  ratio?: number;
}
