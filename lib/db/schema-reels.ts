/**
 * Cuts a teammate's own Claude Code uploaded through the connector for the Reels review pipeline
 * (Review and edit, then Final review, then the Calendar). Re-exported from ./schema.
 *
 * One row per (brand, job, cut id): a new upload of the same cut becomes the next version in the same
 * row. The video is on R2 (`cut.preview` / `cut.final` hold keys, which never leave the server).
 *
 * Separation: a row belongs to one brand (`brand_id`) of one workspace (`workspace_id`). Routes reach
 * it with `requireOwned(reelCuts, ref)`, which checks the caller against the row's brand, and every
 * read and write after that is filtered by that same brand and workspace (lib/reels/stores/cloud.ts).
 * The connector's tools only touch rows of the brand they were checked against.
 */
import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { CutVersion, PendingUpload, ReelCutStatus, UploadedCut } from "@/lib/reels/stores/types";
import { brands, workspaces } from "./schema";

export const reelCuts = pgTable(
  "reel_cuts",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    /** The job folder's name on the teammate's computer. */
    job: text().notNull(),
    /** The cut's id in that job's manifest. */
    cutId: text("cut_id").notNull(),
    cut: jsonb().$type<UploadedCut>().notNull(),
    /** 0 until the first upload finishes, then 1, 2, ... */
    version: integer().notNull().default(0),
    status: text().$type<ReelCutStatus>().notNull().default("pending"),
    /** The upload in flight, between start_cut_upload and finish_cut_upload. */
    pending: jsonb().$type<PendingUpload>(),
    /** Earlier versions' files, oldest first. */
    history: jsonb().$type<CutVersion[]>().notNull().default(sql`'[]'::jsonb`),
    /** Supabase auth user id of whoever uploaded the current version. */
    uploadedBy: uuid("uploaded_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("reel_cuts_brand_job_cut_unique").on(t.brandId, t.job, t.cutId),
    index("reel_cuts_brand_status_idx").on(t.brandId, t.status, t.updatedAt),
    index("reel_cuts_workspace_idx").on(t.workspaceId),
  ],
);
