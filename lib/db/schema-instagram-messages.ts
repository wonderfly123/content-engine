/**
 * Instagram direct messages as Meta pushes them to the webhook (app/api/webhooks/instagram): what the connector's
 * list_direct_messages tool reads. Re-exported from ./schema. Saving starts when the webhook does; nothing is
 * backfilled. Conversations are per brand (one row per brand and other person) and scoped by `brand_id`; messages
 * reach their brand through their conversation. Attachment files and URLs are never kept, only their types.
 * drizzle/0037.
 */
import { boolean, index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { brands } from "./schema";

export const instagramConversations = pgTable(
  "instagram_conversations",
  {
    id: uuid().primaryKey().defaultRandom(),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    /** The brand's Instagram account id the thread belongs to. */
    igAccountId: text("ig_account_id").notNull(),
    /** The other person's Instagram-scoped id. */
    participantId: text("participant_id").notNull(),
    participantUsername: text("participant_username"),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull(),
    lastMessageFromUs: boolean("last_message_from_us").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("instagram_conversations_brand_participant_unique").on(t.brandId, t.participantId),
    index("instagram_conversations_brand_last_message_idx").on(t.brandId, t.lastMessageAt),
  ],
);

export const instagramMessages = pgTable(
  "instagram_messages",
  {
    id: uuid().primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => instagramConversations.id, { onDelete: "cascade" }),
    /** Meta's message id. */
    mid: text().notNull(),
    fromUs: boolean("from_us").notNull(),
    text: text().notNull().default(""),
    attachmentTypes: jsonb("attachment_types").$type<string[]>().notNull().default([]),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    // Per conversation, not table-wide: two brands connected to the same account each keep their own copy.
    uniqueIndex("instagram_messages_conversation_mid_unique").on(t.conversationId, t.mid),
    index("instagram_messages_mid_idx").on(t.mid),
    index("instagram_messages_conversation_sent_idx").on(t.conversationId, t.sentAt),
  ],
);
