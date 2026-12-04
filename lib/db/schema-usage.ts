/**
 * Spend on the platform's own Anthropic key (lib/credentials/platform.ts): one row per covered AI call (or per
 * onboarding research run) made for a workspace that has no working key of its own. Re-exported from ./schema.
 *
 * Read only by the server: the resolver sums a workspace's month to enforce its allowance, and Admin lists the
 * month per workspace. No route lets a workspace read these rows.
 */
import { index, integer, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./schema";

export const platformKeyUsage = pgTable(
  "platform_key_usage",
  {
    id: uuid().primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** asset_tagging, event_name, conversation_naming or brand_research. */
    purpose: text().notNull(),
    model: text().notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("platform_key_usage_workspace_created_idx").on(t.workspaceId, t.createdAt)],
);
