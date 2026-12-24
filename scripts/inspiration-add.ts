/**
 * Add one inspiration creator to a brand and read their reels.
 *
 * Usage: npx tsx scripts/inspiration-add.ts <brand-slug> <handle> [--suggested] [--env <file>]
 */
import { startCli } from "./lib/cli-env";

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  startCli(argv);
  const suggested = argv.includes("--suggested");
  const [slug, rawHandle] = argv.filter((a) => a !== "--suggested");
  const { parseHandleInput } = await import("@/lib/inspiration/handle");
  const handle = parseHandleInput(rawHandle ?? "");
  if (!slug || !handle) throw new Error("Usage: inspiration-add.ts <brand-slug> <handle> [--suggested] [--env <file>]");

  const { eq } = await import("drizzle-orm");
  const { db, schema } = await import("@/lib/db");
  const { addInspirationAccount, refreshInspirationAccount } = await import("@/lib/inspiration/accounts");
  const brands = await db.select({ id: schema.brands.id }).from(schema.brands).where(eq(schema.brands.slug, slug)).limit(2);
  if (brands.length !== 1) throw new Error(brands.length ? `More than one brand has the slug "${slug}".` : `No brand "${slug}".`);
  const brandId = brands[0].id;

  const result = await addInspirationAccount({ brandId, handle, status: suggested ? "suggested" : "approved", suggestedBy: null, storeReels: true });
  if (result.outcome === "failed") throw new Error(`@${handle} not found: ${result.message}`);
  if (result.outcome === "added") {
    console.log(`@${handle} found and added (${result.account.status}), ${result.reels} reels stored`);
    return;
  }
  const again = await refreshInspirationAccount(brandId, result.account.id);
  if (!again || again.account.lastError) throw new Error(`@${handle} was already added; refresh failed: ${again?.account.lastError ?? "not found"}`);
  console.log(`@${handle} was already added (${again.account.status}), ${again.reels} reels stored`);
}

main().then(() => process.exit(0)).catch((err) => { console.error((err as Error).message); process.exit(1); });
