/**
 * Command lines of scripts/replace-asset-files.ts and scripts/remove-replaced-originals.ts. Pure: argv in, options or a
 * message out. Dry run unless --execute is given.
 *
 * replace-asset-files:
 *   --dir <path>        the batch's output folder (its copies/ subfolder holds <asset id>.mp4 and .json); not with --undo
 *   --brand <slug|id>   the brand whose assets are replaced (required)
 *   --only <id,...>     only these asset ids (required with --undo)
 *   --limit <n>         at most n swaps this run
 *   --check-db          dry run only: read (never write) the asset rows, so every skip reason shows
 *   --undo              point the --only assets back at their kept original
 *   --by <name>         who did it, recorded on each swap (default: this machine's user name)
 *   --report <path>     where the JSON report goes (default: <dir>/replace-report-<time>.json, or the current folder)
 *   --execute           really upload, swap, undo (without it nothing is written anywhere)
 *
 * remove-replaced-originals:
 *   --brand <slug|id>   (required)  --list <file> (required; one asset id per line)  --report <path>  --execute
 */

export interface ReplaceArgs {
  dir: string | null;
  brand: string;
  only: string[] | null;
  limit: number;
  checkDb: boolean;
  undo: boolean;
  by: string | null;
  reportPath: string | null;
  execute: boolean;
}

export interface RemoveArgs {
  brand: string;
  list: string;
  reportPath: string | null;
  execute: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Parsed = { values: Map<string, string>; flags: Set<string> } | { error: string };

function split(argv: readonly string[], valueFlags: ReadonlySet<string>, boolFlags: ReadonlySet<string>): Parsed {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf("=");
    const name = eq > 0 ? a.slice(0, eq) : a;
    if (boolFlags.has(name) && eq < 0) flags.add(name);
    else if (valueFlags.has(name)) {
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "" || (eq < 0 && v.startsWith("--"))) return { error: `${name} needs a value.` };
      values.set(name, v);
    } else return { error: `Unknown option ${a}.` };
  }
  return { values, flags };
}

export function parseReplaceArgs(argv: readonly string[]): { ok: true; args: ReplaceArgs } | { ok: false; error: string } {
  const p = split(argv, new Set(["--dir", "--brand", "--only", "--limit", "--by", "--report"]), new Set(["--check-db", "--undo", "--execute"]));
  if ("error" in p) return { ok: false, error: p.error };
  const brand = p.values.get("--brand");
  if (!brand) return { ok: false, error: "--brand <slug or id> is required." };
  const undo = p.flags.has("--undo");
  const dir = p.values.get("--dir") ?? null;
  if (!undo && !dir) return { ok: false, error: "--dir <path> is required." };
  if (undo && dir) return { ok: false, error: "--undo works from the database only; leave out --dir." };
  let only: string[] | null = null;
  const rawOnly = p.values.get("--only");
  if (rawOnly !== undefined) {
    const ids = rawOnly.split(",").map((s) => s.trim()).filter(Boolean);
    const bad = ids.find((id) => !UUID.test(id));
    if (bad || ids.length === 0) return { ok: false, error: `--only takes asset ids separated by commas${bad ? `; ${JSON.stringify(bad.slice(0, 60))} is not one` : ""}.` };
    only = [...new Set(ids.map((id) => id.toLowerCase()))];
  }
  if (undo && !only) return { ok: false, error: "--undo needs --only <asset id,...>: undo never runs on everything." };
  const rawLimit = p.values.get("--limit");
  const limit = rawLimit === undefined ? 0 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 0 || limit > 1_000_000) return { ok: false, error: "--limit must be a whole number from 0 to 1000000." };
  if (undo && limit) return { ok: false, error: "--limit does not apply to --undo." };
  return { ok: true, args: { dir, brand, only, limit, checkDb: p.flags.has("--check-db"), undo, by: p.values.get("--by") ?? null, reportPath: p.values.get("--report") ?? null, execute: p.flags.has("--execute") } };
}

export function parseRemoveArgs(argv: readonly string[]): { ok: true; args: RemoveArgs } | { ok: false; error: string } {
  const p = split(argv, new Set(["--brand", "--list", "--report"]), new Set(["--execute"]));
  if ("error" in p) return { ok: false, error: p.error };
  const brand = p.values.get("--brand");
  const list = p.values.get("--list");
  if (!brand) return { ok: false, error: "--brand <slug or id> is required." };
  if (!list) return { ok: false, error: "--list <file> is required: one approved asset id per line." };
  return { ok: true, args: { brand, list, reportPath: p.values.get("--report") ?? null, execute: p.flags.has("--execute") } };
}
