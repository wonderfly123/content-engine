/** Writing the Facebook and Instagram connections the Meta OAuth callback ends with. */
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { channelConnections } from "@/lib/db/schema";

export interface MetaConnectionInput {
  externalAccountId: string;
  token: string;
  expiresAt: Date | null;
  meta: Record<string, unknown>;
}

/**
 * The ad account already chosen for this brand, so that reconnecting an account that sees several
 * does not drop it.
 */
export async function savedAdAccountId(brandId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ metaJson: channelConnections.metaJson })
    .from(channelConnections)
    .where(and(eq(channelConnections.brandId, brandId), eq(channelConnections.channel, "facebook")));
  const id = (row?.metaJson as { adAccountId?: unknown } | null | undefined)?.adAccountId;
  return typeof id === "string" ? id : undefined;
}

export async function upsertMetaConnection(brandId: string, channel: "facebook" | "instagram", input: MetaConnectionInput): Promise<void> {
  const [existing] = await db
    .select({ id: channelConnections.id })
    .from(channelConnections)
    .where(and(eq(channelConnections.brandId, brandId), eq(channelConnections.channel, channel)));

  const values = {
    externalAccountId: input.externalAccountId,
    accessToken: input.token,
    tokenExpiresAt: input.expiresAt,
    status: "connected" as const,
    metaJson: input.meta,
  };
  if (existing) {
    await db.update(channelConnections).set({ ...values, connectedAt: new Date() }).where(eq(channelConnections.id, existing.id));
  } else {
    await db.insert(channelConnections).values({ brandId, channel, ...values });
  }
}
