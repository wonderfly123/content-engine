/**
 * The log of Nekter Support opening an organization to look at it (lib/auth/support-view.ts). One row per view:
 * who, which organization, when it started and when it ended (null while open). A view counts for 60 minutes from
 * `started_at` whether or not it was ended. Re-exported from ./schema.
 *
 * Written only by the server when a Nekter Support person starts or ends a view; read by the Support > Views page.
 * No route lets an organization read these rows.
 */
import { sql } from "drizzle-orm";
import { check, date, index, integer, numeric, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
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

/**
 * What each service cost in a month (Nekter Support > Spend, "By service"). Rows with source `entered` are typed in by
 * Nekter Support (Supabase, Vercel, Editor compute, Voyage, Resend, Music); `measured` is reserved for a figure the app
 * could store itself (today the two measured services, Anthropic shared key and Cloudflare R2, are computed on the fly
 * and not stored). `month` is the first day of the month. One row per month and service.
 * Written and read only by the server (PUT /api/support/spend). No route lets an organization read these rows.
 */
export const serviceCosts = pgTable(
  "service_costs",
  {
    id: uuid().primaryKey().defaultRandom(),
    month: date({ mode: "string" }).notNull(),
    service: text().notNull(),
    amountUsd: numeric("amount_usd", { precision: 12, scale: 2 }).notNull(),
    source: text().notNull(),
    note: text(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [unique("service_costs_month_service_key").on(t.month, t.service), check("service_costs_source_check", sql`${t.source} in ('measured', 'entered')`)],
);

/**
 * Which spend alerts have already been emailed (lib/support/spend-alerts.ts). One row per month, kind and scope:
 * kind `total` has scope `all`; kind `organization` has the organization's id as scope. The row is written before the
 * email is sent (and removed if the email could not go), so the same alert never goes twice in a month.
 */
export const spendAlertsSent = pgTable(
  "spend_alerts_sent",
  {
    id: uuid().primaryKey().defaultRandom(),
    month: date({ mode: "string" }).notNull(),
    kind: text().notNull(),
    scope: text().notNull(),
    thresholdUsd: numeric("threshold_usd", { precision: 12, scale: 2 }).notNull(),
    amountUsd: numeric("amount_usd", { precision: 12, scale: 2 }).notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [unique("spend_alerts_sent_month_kind_scope_key").on(t.month, t.kind, t.scope), check("spend_alerts_sent_kind_check", sql`${t.kind} in ('total', 'organization')`)],
);

/**
 * People who asked for an account and do not have one yet (lib/auth/access-requests.ts): from the sign-in page's
 * form, or by signing in with a Google account that has no Nekter account. One row per email (trimmed and
 * lowercased). Nekter Support approves or declines them in Support > Requests; an approved row becomes `joined`
 * when that email signs in. Written and read only by the server.
 */
export const accessRequests = pgTable(
  "access_requests",
  {
    id: uuid().primaryKey().defaultRandom(),
    email: text().notNull().unique("access_requests_email_unique"),
    name: text(),
    /** Their Instagram handle, without "@", lowercase. */
    instagram: text(),
    /** What they said they will use Nekter for. */
    reason: text(),
    source: text({ enum: ["form", "google"] }).notNull(),
    status: text({ enum: ["new", "approved", "declined", "joined"] }).notNull().default("new"),
    requestCount: integer("request_count").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    lastRequestedAt: timestamp("last_requested_at", { withTimezone: true }).defaultNow().notNull(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    /** Supabase auth user id of the Nekter Support person who approved or declined it. */
    decidedBy: uuid("decided_by"),
    joinedAt: timestamp("joined_at", { withTimezone: true }),
  },
  (t) => [
    check("access_requests_source_check", sql`${t.source} in ('form', 'google')`),
    check("access_requests_status_check", sql`${t.status} in ('new', 'approved', 'declined', 'joined')`),
  ],
);
