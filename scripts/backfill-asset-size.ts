/**
 * One-off: fills width, height and orientation on video assets held in R2 that have none (clips tagged through
 * the frames container before it reported its size). Runs the local ffprobe on a presigned link, applies the
 * file's rotation (lib/assets/video-size.ts) and writes only the columns that are still null.
 *
 *   npx tsx scripts/backfill-asset-size.ts [--brand <slug>] [--limit <n>] [--go] [--env <file>]
 *     (no --go)  dry run: shows what it would write, writes nothing
 *     --go       writes
 * Needs ffprobe on the PATH, the database and R2 settings in the env file. One clip failing never stops the run.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { startCli } from "./lib/cli-env";

const run = promisify(execFile);
const USAGE = "Usage: backfill-asset-size.ts [--brand <slug>] [--limit <n>] [--go] [--env <file>]";
const CONCURRENCY = 4;
const PROBE_TIMEOUT_MS = 120_000;

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  startCli(argv);
  let brand: string | undefined;
  let limit = 0;
  let go = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--brand") brand = argv[++i];
    else if (argv[i] === "--limit") limit = Number(argv[++i]);
    else if (argv[i] === "--go") go = true;
    else if (argv[i] === "--dry-run") go = false;
    else throw new Error(`Unknown option ${argv[i]}. ${USAGE}`);
  }
  if (argv.includes("--brand") && !brand) throw new Error(`--brand needs a slug. ${USAGE}`);
  if (argv.includes("--limit") && !(Number.isInteger(limit) && limit > 0)) throw new Error(`--limit needs a whole number above 0. ${USAGE}`);

  const { and, eq, isNull, like, or } = await import("drizzle-orm");
  const { db, schema } = await import("@/lib/db");
  const { presignGet, R2_URI_PREFIX } = await import("@/lib/storage/r2");
  const { displayedSizeOf } = await import("@/lib/assets/video-size");
  const { orientationOf } = await import("@/lib/assets/vocab");
  const { assets, brands } = schema;

  const where = and(
    eq(assets.kind, "video"),
    like(assets.storageUrl, `${R2_URI_PREFIX}%`),
    or(isNull(assets.width), isNull(assets.height)),
    ...(brand ? [eq(brands.slug, brand)] : []),
  );
  const base = db
    .select({ id: assets.id, label: assets.label, storageUrl: assets.storageUrl, width: assets.width, height: assets.height, orientation: assets.orientation })
    .from(assets)
    .innerJoin(brands, eq(brands.id, assets.brandId))
    .where(where);
  const rows = await (limit ? base.limit(limit) : base);
  console.log(`${go ? "Writing" : "Dry run"}: ${rows.length} video(s) in R2 without a full size${brand ? ` (brand ${brand})` : ""}.`);

  const tally = { filled: 0, unreadable: 0, failed: 0 };
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < rows.length) {
      const row = rows[next++];
      const name = `${row.id} ${row.label ?? ""}`.trim();
      try {
        const link = presignGet(row.storageUrl.slice(R2_URI_PREFIX.length), 60 * 60);
        const { stdout } = await run("ffprobe", ["-v", "error", "-protocol_whitelist", "file,https,tcp,tls,crypto", "-print_format", "json", "-show_streams", link], { timeout: PROBE_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 });
        const size = displayedSizeOf(JSON.parse(stdout));
        if (!size) {
          tally.unreadable++;
          console.log(`  no size  ${name}`);
          continue;
        }
        // Only what is still null: a size the browser or importer recorded stays.
        const width = row.width ?? size.width;
        const height = row.height ?? size.height;
        const set = { ...(row.width == null ? { width } : {}), ...(row.height == null ? { height } : {}), ...(row.orientation == null ? { orientation: orientationOf(width, height) } : {}) };
        if (go) await db.update(assets).set(set).where(eq(assets.id, row.id));
        tally.filled++;
        console.log(`  ${go ? "filled" : "would fill"}  ${name}  ${size.width}x${size.height}  ${orientationOf(size.width, size.height) ?? ""}`);
      } catch (err) {
        tally.failed++;
        // The message can hold the presigned link: show only its first line without any link.
        const message = String((err as Error)?.message ?? err).split("\n")[0].replace(/https?:\/\/\S+/g, "[link]").slice(0, 160);
        console.log(`  failed   ${name}  ${message}`);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker));

  console.log(`\n${go ? "Filled" : "Would fill"} ${tally.filled}, no readable video stream ${tally.unreadable}, failed ${tally.failed}, of ${rows.length}.`);
  return tally.failed ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
