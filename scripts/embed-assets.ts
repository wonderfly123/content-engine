/**
 * Makes (or refreshes) the search vectors of a brand's assets, for semantic search in the Assets library.
 *
 *   npx tsx --env-file=.env.local scripts/embed-assets.ts --brand <slug> [--execute] [--limit N] [--all]
 *     (no flag)   dry run: counts the assets with no vector or a stale one, and estimates tokens and cost. Writes nothing, calls nothing.
 *     --execute   embeds them with Voyage in batches of 64 and saves the vectors (needs VOYAGE_API_KEY).
 *     --limit N   handles at most N assets this run (the rest next time).
 *     --all       treats every asset as needing a vector, even current ones (use after changing what the text holds).
 *
 * Safe to run again: an asset whose text is unchanged since its vector was made is skipped.
 */
import { eq } from "drizzle-orm";
import { hashSource, loadEmbedRows, sourceOfRow } from "@/lib/assets/embed";
import { db } from "@/lib/db";
import { assets, brands } from "@/lib/db/schema";
import { VOYAGE_BATCH, VOYAGE_USD_PER_MTOK, embedDocumentsWithUsage, voyageConfigured } from "@/lib/embeddings/voyage";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
/** Voyage bills by token; roughly four characters each. */
const estimateTokens = (text: string): number => Math.ceil(text.length / 4);
const usd = (tokens: number): string => `$${((tokens / 1_000_000) * VOYAGE_USD_PER_MTOK).toFixed(4)}`;

async function main() {
  const slug = value("brand");
  if (!slug) throw new Error("Usage: embed-assets.ts --brand <slug> [--execute] [--limit N] [--all]");
  const limit = value("limit") ? Number(value("limit")) : Infinity;
  if (!(limit > 0)) throw new Error("--limit must be a positive number.");
  const [brand] = await db.select({ id: brands.id, name: brands.name }).from(brands).where(eq(brands.slug, slug)).limit(1);
  if (!brand) throw new Error(`No brand with the slug "${slug}".`);

  const ids = (await db.select({ id: assets.id }).from(assets).where(eq(assets.brandId, brand.id))).map((r) => r.id);
  const todo: Array<{ id: string; text: string; hash: string; why: "new" | "stale" | "all" }> = [];
  let current = 0;
  let empty = 0;
  for (let i = 0; i < ids.length; i += 500) {
    for (const r of await loadEmbedRows(ids.slice(i, i + 500))) {
      const text = sourceOfRow(r);
      const hash = hashSource(text);
      if (!text) empty++;
      else if (flag("all")) todo.push({ id: r.id, text, hash, why: "all" });
      else if (r.hash === null) todo.push({ id: r.id, text, hash, why: "new" });
      else if (r.hash !== hash) todo.push({ id: r.id, text, hash, why: "stale" });
      else current++;
    }
  }
  const batch = todo.slice(0, limit);
  const tokens = batch.reduce((n, t) => n + estimateTokens(t.text), 0);
  const count = (why: string) => todo.filter((t) => t.why === why).length;
  console.log(`${brand.name}: ${ids.length} assets. Up to date: ${current}. No text to embed: ${empty}.`);
  console.log(`To embed: ${todo.length} (${count("new")} without a vector, ${count("stale")} out of date${flag("all") ? `, ${count("all")} forced by --all` : ""})${batch.length < todo.length ? `, ${batch.length} this run (--limit)` : ""}.`);
  console.log(`Estimate for ${batch.length}: ~${tokens.toLocaleString()} tokens, about ${usd(tokens)} (voyage-3-lite at $${VOYAGE_USD_PER_MTOK} per million tokens).`);

  if (!flag("execute")) {
    console.log("Dry run: nothing was embedded. Add --execute to do it.");
    return;
  }
  if (!voyageConfigured()) throw new Error("VOYAGE_API_KEY is not set (run with --env-file=.env.local).");
  let done = 0;
  let failed = 0;
  let billed = 0;
  for (let i = 0; i < batch.length; i += VOYAGE_BATCH) {
    const chunk = batch.slice(i, i + VOYAGE_BATCH);
    try {
      const out = await embedDocumentsWithUsage(chunk.map((t) => t.text));
      billed += out.tokens;
      for (const [j, t] of chunk.entries()) {
        await db.update(assets).set({ embedding: out.embeddings[j], embeddedTextHash: t.hash }).where(eq(assets.id, t.id));
        done++;
      }
    } catch (err) {
      failed += chunk.length;
      console.warn(`A batch of ${chunk.length} failed: ${(err as Error).message}`);
    }
    console.log(`${done + failed}/${batch.length}`);
  }
  console.log(`Embedded ${done}, failed ${failed}. Voyage billed ${billed.toLocaleString()} tokens (${usd(billed)}).`);
  if (failed) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error((err as Error).message);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
