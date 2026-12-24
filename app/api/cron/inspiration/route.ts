import { eq } from "drizzle-orm";
import { withCronAuth } from "@/lib/cron/auth";
import { db } from "@/lib/db";
import { inspirationAccounts } from "@/lib/db/schema";
import { indexInspirationAccount } from "@/lib/inspiration/index-account";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Daily: reads every approved inspiration account again, one at a time. One failure never stops the rest. */
export const GET = withCronAuth(async () => {
  const accounts = await db.select({ id: inspirationAccounts.id }).from(inspirationAccounts).where(eq(inspirationAccounts.status, "approved")).orderBy(inspirationAccounts.lastScrapedAt);
  let indexed = 0;
  let failed = 0;
  for (const { id } of accounts) {
    try {
      if ((await indexInspirationAccount(id)).ok) indexed++;
      else failed++;
    } catch (err) {
      console.error(`inspiration account ${id} failed:`, (err as Error).message);
      failed++;
    }
  }
  return { accounts: accounts.length, indexed, failed };
});
