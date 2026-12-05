/**
 * The log of Nekter Support opening an organization to look at it (lib/auth/support-view.ts). One row per view:
 * who, which organization, when it started and when it ended (null while open). A view counts for 60 minutes from
 * `started_at` whether or not it was ended. Re-exported from ./schema.
 *
 * Written only by the server when a Nekter Support person starts or ends a view; read by the Support > Views page.
 * No route lets an organization read these rows.
 */
import { index, pgTable, timestamp, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./schema";

export const supportViews = pgTable(
  "support_views",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** Supabase auth user id of the Nekter Support person (the foreign key lives in the database, as for workspace_members). */
    supportUserId: uuid("support_user_id").notNull(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [index("support_views_user_started_idx").on(t.supportUserId, t.startedAt.desc())],
);
