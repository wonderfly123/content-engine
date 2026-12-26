/**
 * A brand's comment reply settings (brands.settings_json `commentReplies`), which brands have it on, and why replies
 * cannot go out for one. Server only; callers check access to the brand first.
 */
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { META_COMMENTS_SCOPE } from "@/lib/connections/meta-scopes";
import { getCredentialForBrand } from "@/lib/credentials/store";
import { db } from "@/lib/db";
import { brands } from "@/lib/db/schema";
import { asksForComments, missingCommentsReason } from "@/lib/mcp/tools/engagement";
import { instagramAccount, type InstagramAccount } from "./account";
import { commentReplySettings, MAX_GUIDANCE, REPLY_MODES, type CommentRepliesChange, type CommentReplySettings } from "./types";

export const NOT_CONNECTED = "Connect Instagram in Settings > Social accounts first.";
export const NO_KEY = "Add a Claude key in Settings > AI keys first.";

export const settingsChangeSchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(REPLY_MODES).optional(),
  guidance: z.string().trim().max(MAX_GUIDANCE, `Keep the guidance to ${MAX_GUIDANCE} characters or fewer.`).optional(),
});

export type BrandRow = typeof brands.$inferSelect;

export async function brandRow(brandId: string): Promise<BrandRow | null> {
  const [row] = await db.select().from(brands).where(eq(brands.id, brandId)).limit(1);
  return row ?? null;
}

export const settingsOf = (brand: Pick<BrandRow, "settingsJson">) => commentReplySettings(brand.settingsJson?.commentReplies);

/** Every active brand with comment replies switched on. */
export async function enabledBrands(): Promise<BrandRow[]> {
  return db
    .select()
    .from(brands)
    .where(and(eq(brands.status, "active"), sql`${brands.settingsJson} -> 'commentReplies' ->> 'enabled' = 'true'`));
}

/**
 * Saves the given fields with a jsonb merge, so no other setting is touched. Switching on (off to on) stamps
 * `enabledAt`, in the same statement, so two saves cannot disagree about it.
 */
export async function saveCommentReplySettings(brandId: string, change: CommentRepliesChange, now: Date = new Date()): Promise<CommentReplySettings> {
  const patch = JSON.stringify(settingsChangeSchema.parse(change));
  const stored = sql`coalesce(${brands.settingsJson} -> 'commentReplies', '{}'::jsonb)`;
  const stamp =
    change.enabled === true
      ? sql`case when ${stored} ->> 'enabled' = 'true' then '{}'::jsonb else jsonb_build_object('enabledAt', ${now.toISOString()}::text) end`
      : sql`'{}'::jsonb`;
  const [row] = await db
    .update(brands)
    .set({
      settingsJson: sql`coalesce(${brands.settingsJson}, '{}'::jsonb) || jsonb_build_object('commentReplies', ${stored} || ${patch}::jsonb || ${stamp})`,
      updatedAt: now,
    })
    .where(eq(brands.id, brandId))
    .returning({ settings: brands.settingsJson });
  const { enabled, mode, guidance } = commentReplySettings(row?.settings.commentReplies);
  return { enabled, mode, guidance };
}

/** Why Nekter cannot post on this brand's Instagram account, in plain words, or null. */
export function instagramBlocker(account: InstagramAccount | null, workspaceId: string): string | null {
  if (!account) return NOT_CONNECTED;
  return account.scopes.includes(META_COMMENTS_SCOPE) ? null : missingCommentsReason(asksForComments(workspaceId));
}

/** Why replies cannot go out for this brand right now, in plain words, or null when they can. */
export async function replyBlocker(brand: Pick<BrandRow, "id" | "workspaceId">): Promise<string | null> {
  const instagram = instagramBlocker(await instagramAccount(brand.id), brand.workspaceId);
  if (instagram) return instagram;
  return (await getCredentialForBrand(brand.id, "anthropic")) ? null : NO_KEY;
}
