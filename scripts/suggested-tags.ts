/**
 * Prints the tags the AI most often said were missing from a brand's tag list (assets.ai_json.suggestedTags).
 * Read-only: one SELECT, nothing written.
 *
 *   npx tsx --env-file=.env.local scripts/suggested-tags.ts --brand windandsea [--top 30]
 *
 * Add the ones you want to config/tagging/<brand>.json; the next re-tag (--retag) picks them up.
 */
import { and, eq, isNotNull } from "drizzle-orm";
import { countSuggested } from "@/lib/assets/suggested-tags";
import { vocabularyFor } from "@/lib/assets/tag-vocabulary";
import { db, schema } from "@/lib/db";

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const at = (f: string) => argv[argv.indexOf(f) + 1];
  const ref = argv.includes("--brand") ? at("--brand") : undefined;
  const top = argv.includes("--top") ? Number(at("--top")) : 30;
  if (!ref || !Number.isInteger(top) || top < 1 || top > 500) {
    console.error("Usage: tsx scripts/suggested-tags.ts --brand <slug|id> [--top 30]");
    return 2;
  }
  const isId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
  const brands = await db.select({ id: schema.brands.id, slug: schema.brands.slug, name: schema.brands.name }).from(schema.brands).where(isId ? eq(schema.brands.id, ref) : eq(schema.brands.slug, ref)).limit(2);
  if (brands.length !== 1) {
    console.error(brands.length === 0 ? `No brand matches "${ref}".` : "More than one brand matches; pass its id.");
    return 2;
  }
  const rows = await db.select({ aiJson: schema.assets.aiJson }).from(schema.assets).where(and(eq(schema.assets.brandId, brands[0].id), isNotNull(schema.assets.aiJson)));
  const known = vocabularyFor(brands[0].slug);
  const counts = countSuggested(rows, top);
  console.log(`${brands[0].name}: ${rows.length} tagged assets, list of ${known.terms.length} tags.`);
  if (counts.length === 0) console.log("No suggestions yet.");
  for (const c of counts) console.log(`  ${String(c.count).padStart(5)}  ${c.tag}`);
  return 0;
}

main().then((c) => process.exit(c)).catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
