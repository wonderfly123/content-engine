/**
 * Keeps each job's review.json (the editing sessions' working copy) in step with the review state in the
 * database (`reel_cuts` rows, the one record).
 *
 * Usage:
 *   npx tsx scripts/reel-sync.ts pull   [--job <job>] [--force] [--env <file>]
 *   npx tsx scripts/reel-sync.ts push   [--job <job>] [--dry-run] [--env <file>]
 *   npx tsx scripts/reel-sync.ts status [--job <job>] [--env <file>]
 *
 *   pull    writes review.json from the rows and review.base.json (what was written). The first overwrite of a
 *           job copies its review.json to review.backup-<time>.json. A job whose review.json has changes not
 *           pushed yet is left alone unless --force.
 *   push    applies what the session changed since the pull, field by field (lib/reels/sync-plan.ts says who
 *           wins a conflict), creates rows for new cuts (uploading their preview), uploads changed preview and
 *           final files, never deletes a row, then pulls again.
 *   status  what push would do; writes nothing (same as push --dry-run).
 * Exits non-zero when anything failed.
 */
import { startCli } from "./lib/cli-env";

const USAGE = "Usage: reel-sync.ts pull|push|status [--job <job>] [--dry-run] [--force] [--env <file>]";

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  startCli(argv);
  const [command, ...rest] = argv;
  let job: string | undefined;
  let dryRun = false;
  let force = false;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--job") job = rest[++i];
    else if (rest[i] === "--dry-run") dryRun = true;
    else if (rest[i] === "--force") force = true;
    else throw new Error(`Unknown option ${rest[i]}. ${USAGE}`);
  }
  if (rest.includes("--job") && !job) throw new Error(`--job needs a job name. ${USAGE}`);
  const { pull, push } = await import("@/lib/reels/reel-sync");
  const { jobsDir } = await import("@/lib/reels/store");
  const log = (line: string) => console.log(line);
  console.log(`${command} in ${jobsDir()}${job ? ` (job ${job})` : ""}`);
  if (command === "pull") {
    const r = await pull({ job, force, dryRun, log });
    console.log(`\nWrote ${r.written.length} job(s), left ${r.refused.length} with unpushed changes, ${r.failed.length} failed.`);
    return r.failed.length || r.refused.length ? 1 : 0;
  }
  if (command === "push" || command === "status") {
    const r = await push({ job, dryRun: dryRun || command === "status", log });
    const count = (a: string) => r.jobs.reduce((n, j) => n + j.cuts.filter((c) => c.action === a).length, 0);
    const conflicts = r.jobs.reduce((n, j) => n + j.cuts.reduce((m, c) => m + c.conflicts.length, 0), 0);
    console.log(`\n${command === "status" || dryRun ? "Would" : "Did"}: create ${count("create")}, update ${count("update")}, ${conflicts} conflict(s), ${r.failed.length} failed.`);
    return r.failed.length ? 1 : 0;
  }
  throw new Error(USAGE);
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
