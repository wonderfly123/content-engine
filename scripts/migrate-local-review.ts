/**
 * One-time: make the database the one record of review state for every cut in the owner's local review.json
 * files (all stages, and each manifest's `deleted` list). See lib/reels/migrate-plan.ts for the rules.
 *
 * Usage:
 *   npx tsx scripts/migrate-local-review.ts [--dry-run | --go] [--job <job>] [--env <file>]
 *
 * --dry-run (the default) writes nothing: no database writes, no uploads, no files. It prints one line per cut
 * and what a pull would then write. --go writes the rows, uploads the files not in the cloud yet, then pulls so
 * every review.json matches its rows (backing each one up first). Safe to run again. Exits non-zero on any failure.
 */
import { startCli } from "./lib/cli-env";

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  startCli(argv);
  let go = false;
  let job: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--go") go = true;
    else if (argv[i] === "--dry-run") go = false;
    else if (argv[i] === "--job" && argv[i + 1]) job = argv[++i];
    else throw new Error(`Unknown option ${argv[i]}. Usage: migrate-local-review.ts [--dry-run | --go] [--job <job>] [--env <file>]`);
  }
  const { migrate } = await import("@/lib/reels/migrate-local");
  const { jobsDir } = await import("@/lib/reels/store");
  console.log(`${go ? "MIGRATE" : "DRY RUN"}: local review state in ${jobsDir()}${job ? ` (job ${job})` : ""}\n`);
  const summary = await migrate({ go, job, log: (line) => console.log(line) });
  if (!go) console.log("\nDry run: nothing was written. Add --go to migrate.");
  return summary.failed.length ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
