/**
 * Deletes, from R2, library originals that scripts/replace-asset-files.ts replaced with a smaller copy. Deliberately a
 * separate, awkward step: it acts ONLY on the asset ids written one per line in a list file the owner approved (no
 * wildcard, no "all"). Dry run by default: it prints exactly what would be removed (key, size, when replaced, whether the
 * new file is present and the asset points at it). With --execute it deletes each old object and records
 * old_removed_at; it refuses any asset that no longer points at its copy, whose copy is missing from R2, or whose old file
 * another asset uses. Removing cannot be undone: after it, --undo is refused for that asset.
 *
 *   npx tsx --env-file=.env.local scripts/remove-replaced-originals.ts --brand <slug|id> --list <file>
 *   npx tsx --env-file=.env.local scripts/remove-replaced-originals.ts --brand <slug|id> --list <file> --execute
 */
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseRemoveArgs } from "@/lib/library-replace/args";
import { parseRemovalList, planRemoval, removeOriginals } from "@/lib/library-replace/remove";
import { formatRemoval, formatRemovalPlan } from "@/lib/library-replace/report";

async function main(): Promise<number> {
  const parsed = parseRemoveArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`${parsed.error}\nUsage: tsx scripts/remove-replaced-originals.ts --brand <slug|id> --list <file> [--execute]`);
    return 2;
  }
  const args = parsed.args;
  const list = parseRemovalList(await readFile(resolve(args.list), "utf8"));
  if (!list.ok) {
    console.error(`${list.error}\nNothing was removed.`);
    return 2;
  }
  const [{ resolveBrand }, r2, { withRetry }] = await Promise.all([import("./import-library/run"), import("@/lib/storage/r2"), import("@/lib/library-import/retry")]);
  if (!r2.isStorageConfigured()) {
    console.error("R2 is not configured. Run with --env-file=.env.local.");
    return 2;
  }
  const t = await resolveBrand(args.brand);
  const scope = { brandId: t.brandId, workspaceId: t.workspaceId };
  console.log(`Brand: ${t.name} (${t.brandId}); ${list.ids.length} asset ids in ${args.list}.`);
  const storage = {
    head: (key: string) => withRetry(() => r2.headObject(key)),
    remove: async (key: string) => {
      try {
        await r2.deleteObject(key);
      } catch (err) {
        if (err instanceof r2.StorageRequestError && err.status === 404) return; // already gone
        throw err;
      }
    },
  };
  if (!args.execute) {
    console.log(formatRemovalPlan(await planRemoval(scope, list.ids, storage)));
    console.log("\nTo remove them for real, run the same command with --execute.");
    return 0;
  }
  const out = await removeOriginals(scope, list.ids, storage);
  console.log(formatRemoval(out));
  const path = resolve(args.reportPath ?? `remove-report-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  await writeFile(path, JSON.stringify({ kind: "remove-originals", brand: `${t.name} (${t.brandId})`, list: resolve(args.list), at: new Date().toISOString(), outcomes: out }, null, 2));
  console.log(`Report: ${path}`);
  return out.some((o) => o.result === "failed") ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
