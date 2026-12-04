/**
 * Bulk-imports a local folder of event photos and videos into a brand's Assets library: original to the private
 * R2 bucket, a thumbnail (and for video a contact sheet) made with ffmpeg, an asset row, and Claude Haiku 4.5
 * tags (title, sentence, content tags, shot, people, usability) with the event name and month from the folder.
 *
 * Dry run by default (reads the folder only; no network, no database). --retag tags the imported files again (see args.ts). Add --execute to really import.
 * Re-running is safe: files already imported are skipped, and so are files the library already has under another path (same MD5) and files deleted in the app, by path or by contents (--include-deleted brings them back; --list-deleted prints them).
 *
 *   npx tsx scripts/import-library.ts --dir "<folder>" --brand <slug|id> --only-prefix 2026- [--limit N]
 *   npx tsx --env-file=.env.local scripts/import-library.ts --dir "<folder>" --brand <slug|id> --only-prefix 2026- --execute
 *
 * Options are listed in lib/library-import/args.ts. Needs ffmpeg and ffprobe on the PATH, except with --frames=cloud
 * (the Cloudflare frames container makes the videos' pictures and the app tags them; --max-files is required there):
 *
 *   npx tsx --env-file=.env.local scripts/import-library.ts --dir "<folder>" --brand <slug|id> --frames=cloud --max-files 200 --execute
 */
import { readFile, stat, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs, type ImportArgs } from "@/lib/library-import/args";
import { vocabularyFor } from "@/lib/assets/tag-vocabulary";
import { sendAlertEmail } from "@/lib/mail/alert-mail";
import { importSummaryEmail, retagSummaryEmail, retryCommand } from "@/lib/library-import/summary-email";
import { loadConfig } from "@/lib/library-import/config";
import { CostGuard } from "@/lib/library-import/cost-guard";
import { CloudCap, cloudFramesProblem } from "@/lib/library-import/cloud-frames";
import { broughtBack, buildPlan, countSkips, deletedInfo, findDuplicates, needsFingerprint, type Fingerprints, type PlanOptions, type ScannedFile } from "@/lib/library-import/plan";
import { formatPlan, formatRetag, formatRun, gib } from "@/lib/library-import/report";
import { exiftoolAvailable, fillMakes, readExif } from "./import-library/exif";
import { cachePathFor, fingerprintAll, fingerprinter, Md5Cache } from "./import-library/hash";
import { enrich, scanFolder } from "./import-library/scan";

/** The allowance a workspace gets unless one is set (lib/limits/storage.ts), for the dry run's warning only. */
const DEFAULT_STORAGE_BYTES = 5 * 1024 ** 3;

/** --retag: tag the already imported files again from their stored picture. No folder is scanned or uploaded. */
async function retag(args: ImportArgs): Promise<number> {
  const [{ getCredential }, run, rt] = await Promise.all([import("@/lib/credentials/store"), import("./import-library/run"), import("./import-library/retag")]);
  if (!args.execute && !args.checkDb) {
    console.log("RETAG DRY RUN: counting what to tag again reads the database, so add --check-db (read only). Add --execute to really tag.");
    return 0;
  }
  const target = await run.resolveBrand(args.brand);
  const vocabulary = vocabularyFor(target.slug);
  const picked = { vocabulary, onlyPrefix: args.onlyPrefix, limit: args.limit };
  if (!args.execute) {
    console.log(`Brand: ${target.name}; tag list of ${vocabulary.terms.length} terms.`);
    console.log(formatRetag(await rt.retagPlanReport(target.brandId, picked), false));
    return 0;
  }
  const apiKey = await getCredential(target.workspaceId, "anthropic").catch(() => null);
  if (!apiKey) {
    console.error(`No Anthropic key is connected for the workspace of "${target.name}".`);
    return 2;
  }
  const report = await rt.runRetag({ ...picked, target, apiKey, guard: new CostGuard(args.maxCostUsd), concurrency: args.concurrency, ...(args.frames === "cloud" ? { cloud: new CloudCap(args.maxFiles) } : {}) });
  console.log(`\n${formatRetag(report, true)}`);
  const mail = args.noEmail ? null : retagSummaryEmail(report, args);
  if (mail) console.log(`Email: ${(await sendAlertEmail(mail)).sent ? "summary sent" : "not sent"}`);
  if (args.reportPath) await writeFile(resolve(args.reportPath), JSON.stringify(report, null, 2));
  return report.failed > 0 ? 1 : 0;
}

/** Dry run: suggest cleaned names for the NEW events (needs --check-db: it reads the brand's events and key). Writes the map when asked. */
async function suggestNames(args: ImportArgs, configPath: string, cfg: Awaited<ReturnType<typeof loadConfig>>, names: string[]): Promise<void> {
  if (!args.checkDb) {
    console.log("\nEvent names: --suggest-names needs --check-db (it reads which events exist and the workspace's key). Skipped.");
    return;
  }
  const [run, { listEvents }, { cleanEventName, localCleaned }, { getCredential }, nm, { norm }] = await Promise.all([
    import("./import-library/run"), import("@/lib/assets/events"), import("@/lib/assets/clean-name"), import("@/lib/credentials/store"), import("@/lib/library-import/name-map"), import("@/lib/library-import/config"),
  ]);
  const target = await run.resolveBrand(args.brand);
  const existing = new Set((await listEvents(target.brandId)).map((e) => norm(e.name)));
  const fresh = names.filter((n) => !existing.has(norm(n)) && !existing.has(norm(cfg.eventNames.get(norm(n)) ?? n)));
  const key = await getCredential(target.workspaceId, "anthropic").catch(() => null);
  const suggestions: Array<import("@/lib/library-import/name-map").NameSuggestion> = [];
  for (const n of fresh) {
    const mapped = cfg.eventNames.get(norm(n));
    if (mapped) {
      suggestions.push({ from: n, to: mapped, reason: "from the config's eventNames", source: "local" });
      continue;
    }
    const c = key ? (await cleanEventName(key, n, target.name)).cleaned : localCleaned(n);
    suggestions.push({ from: n, to: c.name, reason: c.reason, source: c.source });
  }
  console.log(`\n${nm.formatSuggestions(suggestions, fresh.length)}`);
  const proposed = nm.proposeMap(suggestions, cfg.eventNames);
  if (args.writeNameMap && proposed.length > 0) {
    const raw = JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
    await writeFile(configPath, `${JSON.stringify(nm.mergeNameMap(raw, proposed), null, 2)}\n`);
    console.log(`Wrote ${proposed.length} names to eventNames in ${configPath}. Review and edit them; --execute uses only what is there.`);
  } else if (args.writeNameMap) console.log("Nothing to write: no new name would change.");
  if (args.reportPath) await writeFile(resolve(args.reportPath), JSON.stringify({ nameSuggestions: suggestions }, null, 2));
}

/** --list-deleted: the brand's "deleted in the app, do not import again" lists (paths, and a count of content fingerprints). Read only. */
async function listDeleted(args: ImportArgs): Promise<number> {
  const run = await import("./import-library/run");
  const target = await run.resolveBrand(args.brand);
  const list = await run.readDeletedImportPaths(target.brandId);
  const hashes = await run.readDeletedImportHashes(target.brandId);
  console.log(`${list.length} deleted in the app (not imported again) for ${target.name}; oldest first.`);
  for (const p of list) console.log(p);
  console.log(`${hashes.length} content fingerprints of deleted files (the same file under any other path is not imported again either; not listed one by one).`);
  return 0;
}

/**
 * Fingerprints (MD5) for the files the plan would import: only those not already matched by path, so a dry run stays fast.
 * Read from the cache when the file's size and modified time are unchanged. Needs the database (the library's and the deleted
 * list's fingerprints), so it runs only with --check-db or --execute.
 */
async function fingerprintsFor(run: typeof import("./import-library/run"), brandId: string, args: ImportArgs, files: readonly ScannedFile[], options: PlanOptions, imported: ReadonlySet<string>, duplicates: ReadonlyMap<string, string>, listed: ReadonlySet<string>, fingerprint: (rel: string) => Promise<string>, cache: Md5Cache): Promise<Fingerprints> {
  const candidates = needsFingerprint(files, options, imported, duplicates, deletedInfo(files, listed, duplicates));
  const before = { hits: cache.hits, hashed: cache.hashed };
  if (candidates.length > 0) console.log(`Fingerprinting ${candidates.length} files not matched by path...`);
  const byRel = await fingerprintAll(candidates.map((f) => f.rel), fingerprint, cache);
  console.log(`Fingerprints: ${candidates.length} files checked by contents (${cache.hashed - before.hashed} read from disk, ${cache.hits - before.hits} from ${cache.file}).`);
  const inLibrary = await run.libraryHashes(brandId);
  const deleted = args.includeDeleted ? new Set<string>() : new Set(await run.readDeletedImportHashes(brandId));
  return { byRel, inLibrary, deleted };
}

async function main(): Promise<number> {
  const parsed = parseArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(`${parsed.error}\nUsage: tsx scripts/import-library.ts --dir <folder> --brand <slug|id> [--only-prefix 2026-] [--limit N] [--max-cost USD] [--concurrency N] [--frames=cloud --max-files N] [--execute]`);
    return 2;
  }
  const args = parsed.args;
  if (args.listDeleted) return listDeleted(args);
  if (args.frames === "cloud") {
    const problem = cloudFramesProblem(process.env);
    if (problem && args.execute) {
      console.error(problem);
      return 2;
    }
    console.log(`Frames: cloud. Videos go to the frames container (at most ${args.maxFiles} this run) and the app tags them; photos are tagged here.${problem ? ` Before --execute: ${problem}` : ""}`);
  }
  if (args.retag) return retag(args);
  const dir = resolve(args.dir);
  if (!(await stat(dir).catch(() => null))?.isDirectory()) {
    console.error("--dir is not a folder.");
    return 2;
  }
  const configPath = resolve(args.configPath ?? `config/library-import/${args.brand}.json`);
  const cfg = await loadConfig(configPath);
  const scan = await scanFolder(dir, args.onlyPrefix, cfg);
  const options = { onlyPrefix: args.onlyPrefix, limit: args.limit };

  // What the files themselves say (camera make, capture time), when exiftool is installed; then files that are
  // byte-for-byte the same inside one event (e.g. two folders merged into one event) are found.
  const haveExif = await exiftoolAvailable();
  if (!haveExif) console.log("exiftool is not installed: capture times come from manifests only; the capture source comes from each file's own camera make (read directly), then the folder rules.");
  const eventFiles = scan.files.filter((f) => f.event);
  const exif = haveExif ? await readExif(scan.root, eventFiles.map((f) => f.rel)) : new Map();
  // Files exiftool could not give a make for (or all of them without exiftool): read it from the file itself.
  const madeOut = await fillMakes(scan.root, eventFiles.filter((f) => f.kind === "image" || f.kind === "video"), exif);
  if (madeOut > 0) console.log(`Camera make read from ${madeOut} file(s) directly.`);
  const files = enrich(scan.files, exif, cfg);
  // One MD5 pass per file does both jobs: same-event twins (below) and files the library already has (after the database is read).
  const cache = await Md5Cache.load(cachePathFor(args.brand));
  const fingerprint = fingerprinter(scan.root, cache);
  const duplicates = await findDuplicates(files, fingerprint);
  await cache.save();

  if (!args.execute) {
    // A dry run never touches the database, unless --check-db asks to read which files are already imported.
    let imported = new Set<string>();
    let listed = new Set<string>();
    let prints: Fingerprints | undefined;
    let brandLabel = args.brand;
    if (args.checkDb) {
      const run = await import("./import-library/run");
      const target = await run.resolveBrand(args.brand);
      imported = await run.importedPaths(target.brandId);
      if (!args.includeDeleted) listed = new Set(await run.readDeletedImportPaths(target.brandId));
      brandLabel = `${target.name} (${target.brandId})`;
      prints = await fingerprintsFor(run, target.brandId, args, files, options, imported, duplicates, listed, fingerprint, cache);
    }
    const plan = buildPlan(files, options, imported, duplicates, deletedInfo(files, listed, duplicates), prints);
    console.log(formatPlan(plan, {
      config: configPath, dir, brand: brandLabel, ignored: scan.ignored, dbChecked: args.checkDb, maxCostUsd: args.maxCostUsd, defaultStorageBytes: DEFAULT_STORAGE_BYTES }));
    for (const [dup, keeper] of [...duplicates].slice(0, 20)) console.log(`  duplicate: ${dup}  (same as ${keeper})`);
    if (args.suggestNames) await suggestNames(args, configPath, cfg, plan.byEvent.map((e) => e.name));
    console.log("\nTo import for real, run the same command with --execute (and --env-file=.env.local).");
    return 0;
  }

  const [{ isStorageConfigured }, { getCredential }, { storageRoom }, run] = await Promise.all([
    import("@/lib/storage/r2"),
    import("@/lib/credentials/store"),
    import("@/lib/limits/storage"),
    import("./import-library/run"),
  ]);
  if (!isStorageConfigured()) {
    console.error("R2 is not configured (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET). Run with --env-file=.env.local.");
    return 2;
  }
  const target = await run.resolveBrand(args.brand);
  const apiKey = await getCredential(target.workspaceId, "anthropic").catch(() => null);
  if (!apiKey) {
    console.error(`No Anthropic key is connected for the workspace of "${target.name}". Add it in Settings > Integrations first.`);
    return 2;
  }
  const imported = await run.importedPaths(target.brandId);
  const listed = args.includeDeleted ? new Set<string>() : new Set(await run.readDeletedImportPaths(target.brandId));
  const prints = await fingerprintsFor(run, target.brandId, args, files, options, imported, duplicates, listed, fingerprint, cache);
  const plan = buildPlan(files, options, imported, duplicates, deletedInfo(files, listed, duplicates), prints);
  const skips = countSkips(plan.skipped);
  console.log(`Importing ${plan.totals.files} files (${gib(plan.totals.bytes)}) into "${target.name}"; ${skips.already_imported} already imported are skipped, ${skips.in_library} already in the library under another path, ${skips.deleted_in_app} deleted in the app earlier (not imported again). Estimated tagging cost $${plan.totals.estimatedTagUsd.toFixed(2)}, ceiling $${args.maxCostUsd}.`);
  if (plan.totals.files === 0 && !args.retagFailed) return 0;

  const room = await storageRoom(target.workspaceId);
  if (!args.ignoreStorageLimit && room.usedBytes + plan.totals.bytes > room.limitBytes) {
    if (!args.noEmail) await sendAlertEmail({ subject: `[Nekter] Import stopped: storage allowance (${target.name})`, lines: [`The workspace allows ${gib(room.limitBytes)} and uses ${gib(room.usedBytes)}; this import adds ${gib(plan.totals.bytes)}.`, "Raise workspaces.storage_limit_bytes, then run again:", retryCommand(args)] });
    console.error(`The workspace allows ${gib(room.limitBytes)} and uses ${gib(room.usedBytes)}; this import adds ${gib(plan.totals.bytes)}. Raise the workspace's storage allowance first (workspaces.storage_limit_bytes), or pass --ignore-storage-limit.`);
    return 2;
  }

  const report = await run.runImport({ root: scan.root, items: plan.items, events: plan.byEvent, eventNames: cfg.eventNames, target, apiKey, guard: new CostGuard(args.maxCostUsd), vocabulary: vocabularyFor(target.slug), concurrency: args.concurrency, retagFailed: args.retagFailed, md5: fingerprint, ...(args.frames === "cloud" ? { cloud: new CloudCap(args.maxFiles) } : {}) });
  report.duplicatesSkipped = skips.duplicate;
  report.deletedSkipped = skips.deleted_in_app;
  report.inLibrarySkipped = skips.in_library;
  if (args.includeDeleted) {
    // The files that came back are no longer "deleted": take them (their paths and their contents' fingerprints) off the lists, only those now in the library.
    const gone = broughtBack(
      plan.items,
      prints,
      { paths: new Set(await run.readDeletedImportPaths(target.brandId)), hashes: new Set(await run.readDeletedImportHashes(target.brandId)) },
      { paths: await run.importedPaths(target.brandId), hashes: await run.libraryHashes(target.brandId) },
    );
    await run.forgetDeletedImportPaths(target.brandId, gone.paths);
    await run.forgetDeletedImportHashes(target.brandId, gone.hashes);
  }
  console.log(`\n${formatRun(report)}`);
  const summary = args.noEmail ? null : importSummaryEmail(report, args);
  if (summary) console.log(`Email: ${(await sendAlertEmail(summary)).sent ? "summary sent" : "not sent (SMTP or ALERT_EMAIL_TO not set, or it failed)"}`);
  if (args.reportPath) await writeFile(resolve(args.reportPath), JSON.stringify(report, null, 2));
  return report.failed.length > 0 ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
