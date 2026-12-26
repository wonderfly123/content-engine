/** The brand's connected Instagram account, and telling the brand's own comments from everyone else's. Server only. */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { channelConnections } from "@/lib/db/schema";

export interface InstagramAccount {
  accountId: string;
  accessToken: string;
  scopes: string[];
  /** Every id the account goes by. */
  ids: string[];
  /** The account's username, lowercased without the @, when known (the hourly connection check saves it). */
  username: string | null;
}

export async function instagramAccount(brandId: string): Promise<InstagramAccount | null> {
  const [conn] = await db
    .select()
    .from(channelConnections)
    .where(and(eq(channelConnections.brandId, brandId), eq(channelConnections.channel, "instagram")))
    .limit(1);
  if (!conn || conn.status !== "connected") return null;
  const accountId = conn.metaJson.igBusinessId ?? conn.externalAccountId;
  if (!accountId) return null;
  const name = typeof conn.metaJson.accountName === "string" ? conn.metaJson.accountName.replace(/^@/, "").toLowerCase() : "";
  return {
    accountId,
    accessToken: conn.accessToken,
    scopes: conn.metaJson.scopes ?? [],
    ids: [accountId, ...(conn.externalAccountId ? [conn.externalAccountId] : [])],
    username: name || null,
  };
}

/** Whether a comment or reply was written by the account itself. `ownUsername` adds a name learned from the post. */
export function isFromAccount(
  author: { fromId?: string | null; username?: string | null },
  account: Pick<InstagramAccount, "ids" | "username">,
  ownUsername?: string | null,
): boolean {
  if (author.fromId && account.ids.includes(author.fromId)) return true;
  const name = author.username?.toLowerCase();
  if (!name) return false;
  return name === account.username || name === ownUsername?.toLowerCase();
}
