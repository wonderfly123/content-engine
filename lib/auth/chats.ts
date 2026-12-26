/**
 * Chats on or off for a brand (lib/brands/chats.ts). Sits beside lib/auth/workspace.ts and is built
 * from its parts: it never decides who may reach a brand, only whether that brand has Chats.
 *
 * A brand with Chats off answers 403 `{ error: "chats_disabled" }` on every route that reads or
 * changes its threads, starts an edit job or uploads clips for one (`requireChats`, called from
 * `requireConversation` and the routes that name a brand). A message handled without that check is told it is
 * off (lib/conversations/handle.ts). Threads and drafts already made are left untouched.
 */
import { eq, inArray } from "drizzle-orm";
import { AccessError } from "@/lib/auth/workspace";
import { chatsEnabled } from "@/lib/brands/chats";
import { db, schema } from "@/lib/db";

/** The error text a refused request carries (`guard` turns an AccessError into `{ error: message }`). */
export const CHATS_DISABLED = "chats_disabled";

/** Of these brands, the ids that have Chats turned off. */
export async function chatsOffBrandIds(brandIds: string[]): Promise<Set<string>> {
  if (brandIds.length === 0) return new Set();
  const rows = await db.select({ id: schema.brands.id, settings: schema.brands.settingsJson }).from(schema.brands).where(inArray(schema.brands.id, brandIds));
  return new Set(rows.filter((r) => !chatsEnabled(r.settings)).map((r) => r.id));
}

/** Whether this brand has Chats on (a brand that does not exist counts as off). */
export async function brandChatsEnabled(brandId: string): Promise<boolean> {
  const [row] = await db.select({ settings: schema.brands.settingsJson }).from(schema.brands).where(eq(schema.brands.id, brandId)).limit(1);
  return row ? chatsEnabled(row.settings) : false;
}

/**
 * Throws 403 `chats_disabled` when the brand has Chats off. Takes the caller's brand access, or a
 * thread (whose brand may still be unknown: nothing to refuse yet, the brand picker only offers
 * brands that have Chats on).
 */
export async function requireChats(target: { brandId: string | null | undefined }): Promise<void> {
  if (!target.brandId) return;
  if (!(await brandChatsEnabled(target.brandId))) throw new AccessError(403, CHATS_DISABLED);
}
