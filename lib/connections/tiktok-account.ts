/** A brand's TikTok connection in the database: saving it, its status for the screens, disconnecting, and the hourly check. */
import { and, count, eq, inArray, lt, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ChannelConnectionStatus } from "@/lib/db/enums";
import { PUBLISH_MAX_ATTEMPTS } from "@/lib/pipelines/state";
import { freshTikTokConnection, revokeTikTokToken, tiktokApp, tiktokEnabled, type TikTokTokens } from "@/lib/publishing/tiktok-auth";

const { channelConnections, posts } = schema;
const mine = (brandId: string) => and(eq(channelConnections.brandId, brandId), eq(channelConnections.channel, "tiktok"));

export interface TikTokAccountStatus {
  /** The TikTok app's credentials are set on this server. */
  enabled: boolean;
  status: ChannelConnectionStatus | null;
  /** "@username", or the display name; null when TikTok did not say. */
  accountName: string | null;
}

export async function tiktokAccountStatus(brandId: string): Promise<TikTokAccountStatus> {
  if (!tiktokEnabled()) return { enabled: false, status: null, accountName: null };
  const [row] = await db.select({ status: channelConnections.status, metaJson: channelConnections.metaJson }).from(channelConnections).where(mine(brandId)).limit(1);
  const name = row?.metaJson.accountName;
  return { enabled: true, status: row?.status ?? null, accountName: typeof name === "string" ? name : null };
}

export async function saveTikTokConnection(brandId: string, t: TikTokTokens, names: { username: string | null; displayName: string | null }): Promise<void> {
  const values = {
    externalAccountId: t.openId,
    accessToken: t.accessToken,
    refreshToken: t.refreshToken,
    tokenExpiresAt: t.expiresAt,
    connectedAt: new Date(),
    status: "connected" as const,
    metaJson: {
      scopes: t.scopes,
      username: names.username,
      accountName: names.username ? `@${names.username}` : names.displayName,
      refreshExpiresAt: t.refreshExpiresAt?.toISOString() ?? null,
    },
  };
  await db.insert(channelConnections).values({ brandId, channel: "tiktok", ...values }).onConflictDoUpdate({ target: [channelConnections.brandId, channelConnections.channel], set: values });
}

/** Why TikTok cannot be disconnected while posts wait for it. */
export const postsWaiting = (n: number): string => `${n === 1 ? "A TikTok post is" : `${n} TikTok posts are`} still scheduled. Unschedule ${n === 1 ? "it" : "them"} first.`;

/** The brand's TikTok posts that still need its account: scheduled, going out, or failed and about to be tried again. */
async function waitingPosts(brandId: string): Promise<number> {
  const [row] = await db.select({ n: count() }).from(posts).where(and(
    eq(posts.brandId, brandId), eq(posts.channel, "tiktok"),
    or(inArray(posts.status, ["queued", "publishing"]), and(eq(posts.status, "failed"), lt(posts.publishAttempts, PUBLISH_MAX_ATTEMPTS))),
  ));
  return Number(row?.n ?? 0);
}

/** Whether connecting this account would send posts scheduled for the brand's current account to another one. */
export async function movesWaitingPosts(brandId: string, openId: string): Promise<boolean> {
  const [row] = await db.select({ openId: channelConnections.externalAccountId }).from(channelConnections).where(mine(brandId)).limit(1);
  return Boolean(row) && row.openId !== openId && (await waitingPosts(brandId)) > 0;
}

export type Disconnected = { ok: true; removed: boolean } | { ok: false; problem: string };

/** Removes the connection (`removed` is false when there was none) and asks TikTok to revoke the token, or says why not. */
export async function disconnectTikTok(brandId: string, http: typeof fetch = fetch): Promise<Disconnected> {
  const waiting = await waitingPosts(brandId);
  if (waiting > 0) return { ok: false, problem: postsWaiting(waiting) };
  const [row] = await db.delete(channelConnections).where(mine(brandId)).returning({ accessToken: channelConnections.accessToken });
  const app = tiktokApp();
  // The connection is gone here either way; a token TikTok would not revoke (often one that already ended) runs out by itself.
  if (row && app) await revokeTikTokToken(app, row.accessToken, http).catch((err: Error) => console.error(`[tiktok] brand=${brandId} revoke failed: ${err.message}`));
  return { ok: true, removed: Boolean(row) };
}

/** Renews every token that would end before the next hourly run, so an unused connection does not lapse and a dead one shows in alerts. */
export async function checkTikTokConnections(http: typeof fetch = fetch): Promise<{ checked: number; expired: number }> {
  if (!tiktokEnabled()) return { checked: 0, expired: 0 };
  const rows = await db.select({ brandId: channelConnections.brandId }).from(channelConnections).where(and(eq(channelConnections.channel, "tiktok"), eq(channelConnections.status, "connected")));
  let expired = 0;
  for (const { brandId } of rows) {
    // One brand's failure must not stop the brands after it.
    try {
      if ((await freshTikTokConnection(brandId, { withinMs: 75 * 60_000, http }))?.status === "expired") expired++;
    } catch (err) {
      console.error(`[tiktok] brand=${brandId} check failed: ${(err as Error).message}`);
    }
  }
  return { checked: rows.length, expired };
}
