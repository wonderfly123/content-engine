/**
 * Library originals replaced by a smaller prepared copy (scripts/replace-asset-files.ts, lib/library-replace). One row per
 * swap: the asset's old file (kept in R2 until scripts/remove-replaced-originals.ts removes it, `old_removed_at`) and the
 * new one it points at now. Re-exported from ./schema. drizzle/0034.
 *
 * Read and written only by the owner's command-line scripts with the server's connection; no route reads it. Separation:
 * every row carries its brand and workspace, and the scripts only ever look rows up inside the brand they were given.
 * At most one active swap per asset (`undone_at` null); an undone row stays as history.
 */
import { sql } from "drizzle-orm";
import { bigint, index, integer, pgTable, text, timestamp, uniqueIndex, uuid, boolean } from "drizzle-orm/pg-core";
import { assets, brands, workspaces } from "./schema";

export const assetReplacedFiles = pgTable(
  "asset_replaced_files",
  {
    id: uuid().primaryKey().defaultRandom(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    /** The original's R2 key (no r2:// prefix), its size, MD5 (when the row had one) and picture facts at the time of the swap. */
    oldKey: text("old_key").notNull(),
    oldSizeBytes: bigint("old_size_bytes", { mode: "number" }).notNull(),
    oldMd5: text("old_md5"),
    oldWidth: integer("old_width"),
    oldHeight: integer("old_height"),
    oldMimeType: text("old_mime_type"),
    /** True when the swap filled the asset's empty duration (undo empties it again). */
    durationFilled: boolean("duration_filled").notNull().default(false),
    /** The copy: key (lib/storage/keys.ts buildLibraryCopyKey), size, MD5 and picture facts. */
    newKey: text("new_key").notNull(),
    newSizeBytes: bigint("new_size_bytes", { mode: "number" }).notNull(),
    newMd5: text("new_md5").notNull(),
    newWidth: integer("new_width"),
    newHeight: integer("new_height"),
    newMimeType: text("new_mime_type"),
    replacedAt: timestamp("replaced_at", { withTimezone: true }).defaultNow().notNull(),
    replacedBy: text("replaced_by").notNull(),
    /** When the old object was deleted from R2 (scripts/remove-replaced-originals.ts); null while it is still stored. */
    oldRemovedAt: timestamp("old_removed_at", { withTimezone: true }),
    /** --undo: the asset points at the old file again. */
    undoneAt: timestamp("undone_at", { withTimezone: true }),
    undoneBy: text("undone_by"),
    /** Follow-up: the asset's web copy was reset, so the clip editor makes a new one from the current file. */
    webCopyResetAt: timestamp("web_copy_reset_at", { withTimezone: true }),
    /** Follow-up: thumbnail and contact sheet made again from the current file (no AI tagging): pending, done or failed. */
    picturesStatus: text("pictures_status").notNull().default("pending"),
    picturesError: text("pictures_error"),
    picturesDoneAt: timestamp("pictures_done_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("asset_replaced_files_active_unique").on(t.assetId).where(sql`${t.undoneAt} is null`),
    index("asset_replaced_files_brand_old_md5_idx").on(t.brandId, t.oldMd5),
    index("asset_replaced_files_workspace_idx").on(t.workspaceId),
  ],
);
