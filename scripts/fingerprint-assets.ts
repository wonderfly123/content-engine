/**
 * Gives the assets that have a stored R2 file but no content fingerprint their MD5 (lib/assets/md5.ts), by streaming each
 * object from R2 (never held in memory whole) and hashing it. Run it once for the library that existed before fingerprints.
 *
 *   npx tsx --env-file=.env.local scripts/fingerprint-assets.ts --brand <slug> [--execute] [--limit N]
 *     (no flag)   dry run: counts the assets to fingerprint and the bytes that would be read. Writes nothing, reads no files.
 *     --execute   streams each file from R2 and saves its MD5 on the asset (only where it is still empty).
 *     --limit N   handles at most N assets this run (the rest next time).
 *
 * Assets whose storage_url is not an r2:// file (Instagram permalinks, Vercel Blob links) are skipped and counted. Safe to
 * run again: an asset that has a fingerprint is never read again.
 */
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { and, asc, eq, isNull, like, not, sql } from "drizzle-orm";
import { keyFromUrl } from "@/lib/assets/purge";
import { db } from "@/lib/db";
import { assets, brands } from "@/lib/db/schema";
import { getObjectStream, R2_URI_PREFIX } from "@/lib/storage/r2";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const value = (name: string): string | undefined => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const gib = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
const CONCURRENCY = 3;

async function md5OfObject(key: string): Promise<string> {
  const { body } = await getObjectStream(key);
  const h = createHash("md5");
  for await (const chunk of Readable.fromWeb(body as never)) h.update(chunk as Buffer);
  return h.digest("hex");
}

async function main() {
  const slug = value("brand");
  if (!slug) throw new Error("Usage: fingerprint-assets.ts --brand <slug> [--execute] [--limit N]");
  const limit = value("limit") ? Number(value("limit")) : Infinity;
  if (!(limit > 0)) throw new Error("--limit must be a positive number.");
  const found = await db.select({ id: brands.id, name: brands.name, workspaceId: brands.workspaceId }).from(brands).where(eq(brands.slug, slug)).limit(3);
  if (found.length === 0) throw new Error(`No brand with the slug "${slug}".`);
  if (found.length > 1) throw new Error(`More than one brand has the slug "${slug}".`);
  const brand = found[0];

  const missing = and(eq(assets.brandId, brand.id), isNull(assets.contentMd5));
  const todo = await db
    .select({ id: assets.id, storageUrl: assets.storageUrl, sizeBytes: assets.sizeBytes })
    .from(assets)
    .where(and(missing, like(assets.storageUrl, `${R2_URI_PREFIX}%`)))
    .orderBy(asc(assets.createdAt));
  const [{ n: notR2 }] = await db.select({ n: sql<number>`count(*)::int` }).from(assets).where(and(missing, not(like(assets.storageUrl, `${R2_URI_PREFIX}%`))));
  const batch = todo.slice(0, Number.isFinite(limit) ? limit : undefined);
  const bytes = batch.reduce((n, a) => n + (a.sizeBytes ?? 0), 0);
  const unknownSize = batch.filter((a) => a.sizeBytes == null).length;
  console.log(`${brand.name}: ${todo.length} assets with a stored file and no fingerprint${batch.length < todo.length ? `, ${batch.length} this run (--limit)` : ""}; ${notR2} others skipped (not an r2:// file).`);
  console.log(`To read: about ${gib(bytes)}${unknownSize ? ` (+ ${unknownSize} files whose size is not recorded)` : ""}.`);
  if (!flag("execute")) {
    console.log("Dry run: nothing was read or written. Add --execute to do it.");
    return;
  }

  let done = 0;
  let failed = 0;
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, batch.length) }, async () => {
      while (next < batch.length) {
        const a = batch[next++];
        const plan = keyFromUrl(a.storageUrl, brand.workspaceId);
        try {
          if (!plan.ok || !plan.key) throw new Error(plan.ok ? "not a stored file" : plan.reason);
          const md5 = await md5OfObject(plan.key);
          // Only where it is still empty, so a fingerprint a person's upload just wrote is never replaced.
          await db.update(assets).set({ contentMd5: md5 }).where(and(eq(assets.id, a.id), isNull(assets.contentMd5)));
          done++;
        } catch (err) {
          failed++;
          console.warn(`Could not fingerprint ${a.id}: ${(err as Error).message}`);
        }
        if ((done + failed) % 25 === 0) console.log(`${done + failed}/${batch.length}`);
      }
    }),
  );
  console.log(`Done: ${done} fingerprinted, ${failed} failed.`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
