/**
 * How much of a shared outside account (Epidemic Sound) one person's connector may use: a count per
 * user, per workspace and kind, over a rolling 24 hours, kept in `connector_usage` so it survives
 * serverless restarts. A slot is taken BEFORE the outside call, in one transaction holding a
 * per-user advisory lock, so two calls at the last slot cannot both pass. A call that fails
 * for a reason that is not the person's doing hands its slot back (`refundUsage`).
 */
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

const { connectorUsage } = schema;

export type UsageKind = "music_search" | "music_download";

/** Per user, per workspace, per rolling 24 hours. Change them here. */
export const USAGE_LIMITS: Record<UsageKind, number> = { music_search: 40, music_download: 12 };
export const USAGE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface UsageWho {
  workspaceId: string;
  userId: string;
  kind: UsageKind;
}

export type UsageResult = { ok: true; slotId: string; left: number } | { ok: false; limit: number; retryAt: Date };

/** Takes one slot if the person has any left in the last 24 hours; otherwise says when the next one frees up. */
export async function takeUsage(who: UsageWho, now: Date = new Date()): Promise<UsageResult> {
  const limit = USAGE_LIMITS[who.kind];
  const since = new Date(now.getTime() - USAGE_WINDOW_MS);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`connector_usage:${who.workspaceId}:${who.userId}`}))`);
    const rows = await tx
      .select({ at: connectorUsage.createdAt })
      .from(connectorUsage)
      .where(and(eq(connectorUsage.workspaceId, who.workspaceId), eq(connectorUsage.userId, who.userId), eq(connectorUsage.kind, who.kind), gt(connectorUsage.createdAt, since)))
      .orderBy(asc(connectorUsage.createdAt));
    if (rows.length >= limit) {
      // The slot that frees first is the one `rows.length - limit + 1` uses back from the oldest.
      const frees = rows[rows.length - limit]!.at;
      return { ok: false as const, limit, retryAt: new Date(frees.getTime() + USAGE_WINDOW_MS) };
    }
    const [slot] = await tx.insert(connectorUsage).values({ workspaceId: who.workspaceId, userId: who.userId, kind: who.kind, createdAt: now }).returning({ id: connectorUsage.id });
    return { ok: true as const, slotId: slot!.id, left: limit - rows.length - 1 };
  });
}

/** Hands a slot back (the outside call failed through no fault of the person). Never throws. */
export async function refundUsage(slotId: string): Promise<void> {
  try {
    await db.delete(connectorUsage).where(eq(connectorUsage.id, slotId));
  } catch (err) {
    console.error("connector usage refund failed:", err);
  }
}

/** A plain sentence for a person who has used their share, saying when to try again. */
export function limitMessage(what: string, limit: number, retryAt: Date, now: Date = new Date()): string {
  const minutes = Math.max(1, Math.ceil((retryAt.getTime() - now.getTime()) / 60_000));
  const wait = minutes >= 120 ? `${Math.ceil(minutes / 60)} hours` : minutes >= 60 ? "about an hour" : `${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `You have used your ${limit} ${what} for the last 24 hours. Try again in ${wait}, or use the brand's saved music.`;
}
