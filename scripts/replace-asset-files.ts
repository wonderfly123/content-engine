/**
 * Replaces the stored file of library videos with the smaller prepared copy the library-copy batch made
 * (`<dir>/copies/<asset id>.mp4` + `.json`). The copy keeps the original's timeline (length and frame rate), so cuts,
 * clip lists, caption times and people's on-screen times stay valid; the title, description, tags, event, people and
 * search vector stay as they are. The thumbnail and contact sheet are made again from the copy (no AI), and the web copy
 * is reset so the clip editor makes a new one. lib/library-replace says how each step is checked.
 *
 * Dry run by default (reads the folder and runs ffprobe; no network, no database unless --check-db, which only reads).
 * The original is NEVER deleted here: after --execute it is still in R2 and --undo points the asset back at it.
 * Removing originals is a separate step: scripts/remove-replaced-originals.ts, from a list the owner approved.
 *
 *   npx tsx scripts/replace-asset-files.ts --dir "<dir>" --brand <slug|id> [--only <id,...>] [--limit N]
 *   npx tsx --env-file=.env.local scripts/replace-asset-files.ts --dir "<dir>" --brand <slug|id> --check-db
 *   npx tsx --env-file=.env.local scripts/replace-asset-files.ts --dir "<dir>" --brand <slug|id> [--limit N] --execute
 *   npx tsx --env-file=.env.local scripts/replace-asset-files.ts --brand <slug|id> --undo --only <id,...> [--execute]
 *
 * Options: lib/library-replace/args.ts. Needs ffprobe (and ffmpeg for the pictures with --execute) on the PATH.
 * A JSON report of each run goes to --report, else <dir>/replace-report-<time>.json (undo: the current folder).
 */
import { writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { join, resolve } from "node:path";
import { parseReplaceArgs, type ReplaceArgs } from "@/lib/library-replace/args";
import type { Deps } from "@/lib/library-replace/execute";
import { buildPlan } from "@/lib/library-replace/plan";
import { formatReplacePlan, formatRun, formatUndo, summarise, type Leftovers } from "@/lib/library-replace/report";
import { md5OfFile, scanCopies } from "@/lib/library-replace/scan";

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-");

async function target(brand: string) {
  const { resolveBrand } = await import("./import-library/run");
  const t = await resolveBrand(brand);
  return { scope: { brandId: t.brandId, workspaceId: t.workspaceId }, label: `${t.name} (${t.brandId})` };
}

/** The real storage and pictures (only loaded for --execute). */
async function realDeps(): Promise<Deps> {
  const [{ headObject }, { putFile }, { remakeVideoPictures }] = await Promise.all([import("@/lib/storage/r2"), import("./import-library/upload"), import("@/lib/media/describe")]);
  const { withRetry } = await import("@/lib/library-import/retry");
  return {
    head: (key) => withRetry(() => headObject(key)),
    upload: async (key, file, size, type) => {
      await putFile(key, file, size, type);
    },
    md5: md5OfFile,
    remakePictures: (assetId, source) => remakeVideoPictures(assetId, source ? { source } : {}),
  };
}

async function writeReport(path: string, body: unknown): Promise<void> {
  await writeFile(path, JSON.stringify(body, null, 2));
  console.log(`Report: ${path}`);
}

async function undo(args: ReplaceArgs): Promise<number> {
  const { runUndo } = await import("@/lib/library-replace/execute");
  const { scope, label } = await target(args.brand);
  if (args.execute) {
    const { isStorageConfigured } = await import("@/lib/storage/r2");
    if (!isStorageConfigured()) {
      console.error("R2 is not configured. Run with --env-file=.env.local.");
      return 2;
    }
  }
  console.log(`Brand: ${label}`);
  const deps = args.execute ? await realDeps() : ({} as Deps);
  const out = await runUndo(scope, args.only ?? [], args.by ?? userInfo().username, args.execute, deps);
  console.log(formatUndo(out, args.execute));
  if (args.execute) await writeReport(resolve(args.reportPath ?? `undo-report-${stamp()}.json`), { kind: "undo", brand: label, at: new Date().toISOString(), outcomes: out });
  return out.some((o) => o.result === "failed") ? 1 : 0;
}

async function main(): Promise<number> {
  const parsed = parseReplaceArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`${parsed.error}\nUsage: tsx scripts/replace-asset-files.ts --dir <folder> --brand <slug|id> [--only <id,...>] [--limit N] [--check-db] [--execute]\n       tsx scripts/replace-asset-files.ts --brand <slug|id> --undo --only <id,...> [--execute]`);
    return 2;
  }
  const args = parsed.args;
  if (args.undo) return undo(args);
  const dir = resolve(args.dir!);
  const only = args.only ? new Set(args.only) : undefined;
  const scan = await scanCopies(dir, { only });
  const notInFolder = (args.only ?? []).filter((id) => !scan.entries.some((e) => e.id === id));

  const readDb = args.execute || args.checkDb;
  const t = readDb ? await target(args.brand) : null;
  const facts = t ? await (await import("@/lib/library-replace/db")).loadFacts(t.scope, scan.entries.map((e) => e.id)) : undefined;
  const leftovers: Leftovers | null = t ? await (await import("@/lib/library-replace/db")).storedLeftovers(t.scope.workspaceId) : null;
  const plan = buildPlan(scan.entries, t?.scope.workspaceId ?? "", facts, args.limit);

  if (!args.execute) {
    console.log(formatReplacePlan(plan, { dir, brand: t?.label ?? args.brand, dbChecked: !!facts, ignored: scan.ignored, notInFolder, leftovers }));
    console.log("\nTo replace for real, run the same command with --execute (and --env-file=.env.local).");
    return 0;
  }

  const { isStorageConfigured } = await import("@/lib/storage/r2");
  if (!isStorageConfigured()) {
    console.error("R2 is not configured (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET). Run with --env-file=.env.local.");
    return 2;
  }
  const { runReplace } = await import("@/lib/library-replace/execute");
  const todo = new Set(plan.items.filter((i) => i.status !== "skip").map((i) => i.id));
  const entries = scan.entries.filter((e) => todo.has(e.id));
  console.log(`Brand: ${t!.label}. Replacing ${plan.totals.replace} originals (${plan.totals.alreadyReplaced} already replaced: follow-ups only); ${plan.totals.skipped} skipped by the plan.`);
  const outcomes = await runReplace(t!.scope, entries, args.by ?? userInfo().username, await realDeps(), (line) => console.log(line));
  const after = await (await import("@/lib/library-replace/db")).storedLeftovers(t!.scope.workspaceId);
  console.log(`\n${formatRun(outcomes, after)}`);
  const planSkipped = plan.items.filter((i) => i.status === "skip").map((i) => ({ id: i.id, reasons: i.reasons }));
  await writeReport(resolve(args.reportPath ?? join(dir, `replace-report-${stamp()}.json`)), {
    kind: "replace", brand: t!.label, dir, at: new Date().toISOString(), summary: summarise(outcomes), outcomes, planSkipped, notInFolder, overLimit: plan.overLimit, storedLeftovers: after,
  });
  return outcomes.some((o) => o.result === "failed") ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
