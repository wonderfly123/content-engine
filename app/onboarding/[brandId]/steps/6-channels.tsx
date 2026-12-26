import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { channelConnections } from "@/lib/db/schema";
import { META_CONNECTED_MESSAGE } from "@/lib/connections/meta-messages";
import { metaScopesForWorkspace } from "@/lib/connections/meta-scopes-workspace";
import { metaStatusLines } from "@/lib/connections/meta-status";
import { MetaConnectCard } from "@/components/onboarding/meta-connect-card";
import { TikTokConnectCard } from "@/components/onboarding/tiktok-connect-card";
import { tiktokAccountStatus } from "@/lib/connections/tiktok-account";
import type { Brand } from "../page";

interface Step6Props {
  brand: Brand;
  /** Why the last Meta or TikTok connection did not finish. */
  notice?: string | null;
  /** The person has just come back from a sign-in that connected both. */
  justConnected?: boolean;
}

/** Settings > Social accounts. Onboarding's own Instagram card is in ./extras.tsx. */
export async function Step6Channels({ brand, notice, justConnected }: Step6Props) {
  const rows = await db
    .select({
      channel: channelConnections.channel,
      status: channelConnections.status,
      metaJson: channelConnections.metaJson,
    })
    .from(channelConnections)
    .where(eq(channelConnections.brandId, brand.id));
  const lines = metaStatusLines(
    rows.map((r) => ({
      channel: r.channel,
      status: r.status,
      accountName: typeof r.metaJson.accountName === "string" ? r.metaJson.accountName : null,
    })),
  );
  const tiktok = await tiktokAccountStatus(brand.id);
  // The address alone does not earn the line: both connections have to be there.
  const confirmed = justConnected && lines.every((l) => l.state === "connected");

  return (
    <div className="space-y-4">
      <h2 className="text-xl font-semibold">Social accounts</h2>

      {notice && (
        <p className="rounded-md border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive" role="alert">
          {notice}
        </p>
      )}
      {confirmed && (
        <p className="text-sm text-green-700" role="status">
          {META_CONNECTED_MESSAGE}
        </p>
      )}

      <MetaConnectCard
        brandId={brand.id}
        lines={lines}
        appId={process.env.NEXT_PUBLIC_META_APP_ID}
        redirectUri={process.env.NEXT_PUBLIC_META_OAUTH_REDIRECT_URI}
        scopes={metaScopesForWorkspace(brand.workspaceId)}
      />
      {/* Hidden until the TikTok app's credentials are set on the server. */}
      {tiktok.enabled && <TikTokConnectCard brandId={brand.id} account={tiktok} />}
    </div>
  );
}
