/**
 * The import script's command line. Dry run unless --execute is given. Pure: takes argv, returns options or a message.
 *
 *   --dir <path>            folder to import (required)
 *   --brand <slug|id>       the brand whose Assets library receives the files (required)
 *   --config <path>         folder rules (default config/library-import/<brand slug>.json when it exists)
 *   --only-prefix <text>    only top-level folders whose name starts with this (default: every event folder)
 *   --limit <n>             at most n new files this run
 *   --max-cost <usd>        stop tagging when this run would spend more (default 15)
 *   --concurrency <n>       files in flight at once, 1 to 8 (default 3)
 *   --check-db              dry run only: read (never write) which files are already imported
 *   --retag                 tag again, with the current prompt and tag list, the files already imported (no folder scan, no upload;
 *                           honours --only-prefix, --limit, --max-cost; never touches picks, events or hand edits)
 *   --retag-failed          also tag again the imported files whose tagging failed
 *   --ignore-storage-limit  go ahead even when the files would pass the workspace's storage allowance
 *   --suggest-names         dry run (with --check-db): suggest cleaned names for NEW events (AI with the workspace key, else a local tidy)
 *   --write-name-map        dry run: write those suggestions into the config's eventNames for review; --execute uses only what is there
 *   --include-deleted       also import files deleted in the app earlier (ignores the brand's "do not import again" lists, paths and
 *                           content fingerprints, for this run; with --execute, the paths and fingerprints that come back are taken off)
 *   --list-deleted          print the brand's "deleted in the app, do not import again" list (the paths, and how many content
 *                           fingerprints) and stop (read only; needs only --brand)
 *   --no-email              do not email a summary when a run has failures or stops early
 *   --report <path>         also write the final report as JSON to this file
 *   --execute               really upload, file and tag (without it nothing is written anywhere)
 */
import { DEFAULT_MAX_COST_USD } from "./cost-guard";

export interface ImportArgs {
  dir: string;
  brand: string;
  configPath: string | null;
  onlyPrefix: string;
  limit: number;
  maxCostUsd: number;
  concurrency: number;
  execute: boolean;
  checkDb: boolean;
  retag: boolean;
  noEmail: boolean;
  suggestNames: boolean;
  writeNameMap: boolean;
  retagFailed: boolean;
  includeDeleted: boolean;
  listDeleted: boolean;
  ignoreStorageLimit: boolean;
  reportPath: string | null;
}

const VALUE_FLAGS = new Set(["--dir", "--brand", "--only-prefix", "--limit", "--max-cost", "--concurrency", "--report", "--config"]);
const BOOL_FLAGS = new Set(["--execute", "--check-db", "--retag", "--retag-failed", "--ignore-storage-limit", "--no-email", "--suggest-names", "--write-name-map", "--include-deleted", "--list-deleted"]);

export function parseArgs(argv: readonly string[]): { ok: true; args: ImportArgs } | { ok: false; error: string } {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf("=");
    const name = eq > 0 ? a.slice(0, eq) : a;
    if (BOOL_FLAGS.has(name) && eq < 0) flags.add(name);
    else if (VALUE_FLAGS.has(name)) {
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "" || (eq < 0 && v.startsWith("--"))) return { ok: false, error: `${name} needs a value.` };
      values.set(name, v);
    } else return { ok: false, error: `Unknown option ${a}.` };
  }
  const dir = values.get("--dir");
  const brand = values.get("--brand");
  const retag = flags.has("--retag");
  if (!dir && !retag && !flags.has("--list-deleted")) return { ok: false, error: "--dir <path> is required." };
  if (!brand) return { ok: false, error: "--brand <slug or id> is required." };

  const num = (flag: string, fallback: number, min: number, max: number): number | string => {
    const raw = values.get(flag);
    if (raw === undefined) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= min && n <= max ? n : `${flag} must be a number from ${min} to ${max}.`;
  };
  const limit = num("--limit", 0, 0, 1_000_000);
  const maxCost = num("--max-cost", DEFAULT_MAX_COST_USD, 0, 10_000);
  const concurrency = num("--concurrency", 3, 1, 8);
  for (const v of [limit, maxCost, concurrency]) if (typeof v === "string") return { ok: false, error: v };
  if (!Number.isInteger(limit) || !Number.isInteger(concurrency)) return { ok: false, error: "--limit and --concurrency must be whole numbers." };

  return {
    ok: true,
    args: {
      dir: dir ?? "",
      brand,
      configPath: values.get("--config") ?? null,
      onlyPrefix: values.get("--only-prefix") ?? "",
      limit: limit as number,
      maxCostUsd: maxCost as number,
      concurrency: concurrency as number,
      execute: flags.has("--execute"),
      checkDb: flags.has("--check-db"),
      retag,
      noEmail: flags.has("--no-email"),
      suggestNames: flags.has("--suggest-names") || flags.has("--write-name-map"),
      writeNameMap: flags.has("--write-name-map"),
      retagFailed: flags.has("--retag-failed"),
      includeDeleted: flags.has("--include-deleted"),
      listDeleted: flags.has("--list-deleted"),
      ignoreStorageLimit: flags.has("--ignore-storage-limit"),
      reportPath: values.get("--report") ?? null,
    },
  };
}
