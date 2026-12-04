/**
 * `reel:sync pull` and `reel:sync push` (scripts/reel-sync.ts): keeps each job's review.json, the editing
 * sessions' working copy, in step with the `reel_cuts` rows. Decisions are in ./sync-plan.ts; this does the
 * reading, writing and printing. Runs on the owner's machine only.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { BASE_FILE, MANIFEST_FILE, cutsDir, listJobs, manifestPath, readJsonFile, writeJsonFile, type ReelCut, type ReelManifest } from "./store";
import { createLocalRow, localRows, ownerScopeBySlug, rowsOfJob, setRowCut, stampsOf, type LocalRow } from "./local-rows";
import { newRowCut } from "./migrate-plan";
import { effectiveStage, postStates, type ReelCutRow } from "./stores/cloud";
import { pushLocalFile } from "./stores/cloud-file";
import { applyChanges, hasUnpushed, manifestCutOf, needsUpload, planCutPush, planJobPush, pullManifest, type CutPushPlan, type JobPushPlan } from "./sync-plan";

export type Log = (line: string) => void;

const short = (v: unknown): string => {
  const s = v === undefined ? "(none)" : JSON.stringify(v);
  return s.length > 70 ? `${s.slice(0, 67)}...` : s;
};

async function exists(full: string): Promise<boolean> {
  return (await fs.stat(full).catch(() => null)) !== null;
}

/** The rows of a job as review.json cuts (effective stage: a post that went out reads as posted). */
async function rowCuts(rows: ReelCutRow[]): Promise<Map<string, { cut: ReelCut; deleted: boolean; row: ReelCutRow }>> {
  const byBrand = new Map<string, ReelCutRow[]>();
  for (const r of rows) byBrand.set(r.brandId, [...(byBrand.get(r.brandId) ?? []), r]);
  const out = new Map<string, { cut: ReelCut; deleted: boolean; row: ReelCutRow }>();
  for (const [brandId, list] of byBrand) {
    const states = await postStates(brandId, list.map((r) => r.cut.postId ?? ""));
    for (const r of list) {
      if (r.status === "pending") continue;
      out.set(r.cutId, { cut: manifestCutOf(r, effectiveStage(r.cut, states)), deleted: r.status === "deleted", row: r });
    }
  }
  return out;
}

/** Copies review.json to review.backup-<timestamp>.json once per job, before the first overwrite. */
async function backupOnce(job: string, log: Log): Promise<void> {
  const dir = cutsDir(job);
  const file = path.join(dir, MANIFEST_FILE);
  if (!(await exists(file))) return;
  if ((await fs.readdir(dir)).some((f) => /^review\.backup-.*\.json$/.test(f))) return;
  const backup = path.join(dir, `review.backup-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  await fs.copyFile(file, backup);
  log(`  backed up review.json to ${path.basename(backup)}`);
}

export interface PullResult {
  written: string[];
  refused: string[];
  failed: string[];
}

/**
 * Writes each job's review.json from the rows that carry local files, and review.base.json next to it. A job whose
 * file holds work not pushed yet is left alone unless `force` (a forced pull still keeps cuts that have no row).
 */
export async function pull(opts: { job?: string; force?: boolean; dryRun?: boolean; log: Log }): Promise<PullResult> {
  const { log } = opts;
  const result: PullResult = { written: [], refused: [], failed: [] };
  const byJob = new Map<string, LocalRow[]>();
  for (const r of await localRows(opts.job)) byJob.set(r.row.job, [...(byJob.get(r.row.job) ?? []), r]);
  for (const [job, rows] of [...byJob].sort(([a], [b]) => a.localeCompare(b))) {
    try {
      const slugs = [...new Set(rows.map((r) => r.slug))];
      if (slugs.length > 1) throw new Error(`rows of more than one brand (${slugs.join(", ")}) use this job name`);
      if (!(await exists(cutsDir(job)))) {
        log(`${job}: no job folder on this machine, skipped`);
        continue;
      }
      const cuts = await rowCuts(rows.map((r) => r.row));
      const existing = await readJsonFile<ReelManifest>(manifestPath(job));
      const base = await readJsonFile<ReelManifest>(manifestPath(job, BASE_FILE));
      if (existing && base && !opts.force) {
        const plan = planJobPush(base, existing, cuts);
        if (hasUnpushed(plan)) {
          log(`${job}: review.json has changes not pushed yet; run reel:sync push first (or pull --force). Nothing written.`);
          result.refused.push(job);
          continue;
        }
      }
      const all = [...cuts.values()];
      const { manifest, keptUnpushed } = pullManifest({
        job,
        brand: slugs[0],
        existing,
        base,
        ready: all.filter((c) => !c.deleted).map((c) => c.cut),
        deleted: all.filter((c) => c.deleted).map((c) => c.cut),
      });
      log(`${job}: ${manifest.cuts.length - keptUnpushed.length} cut(s) from review${manifest.deleted?.length ? `, ${manifest.deleted.length} deleted` : ""}${keptUnpushed.length ? `; kept ${keptUnpushed.length} new cut(s) not pushed yet: ${keptUnpushed.join(", ")}` : ""}${opts.dryRun ? " (dry run, nothing written)" : ""}`);
      if (opts.dryRun) continue;
      await backupOnce(job, log);
      await writeJsonFile(manifestPath(job), manifest);
      // The base is what came from the rows: new cuts not pushed yet stay "new" for the next push and pull.
      await writeJsonFile(manifestPath(job, BASE_FILE), { ...manifest, cuts: manifest.cuts.filter((c) => !keptUnpushed.includes(c.id)) });
      result.written.push(job);
    } catch (err) {
      log(`${job}: FAILED ${(err as Error).message}`);
      result.failed.push(job);
    }
  }
  return result;
}

function describe(plan: CutPushPlan, uploads: string[], log: Log, job: string): void {
  const head = plan.action === "none" && uploads.length === 0 ? null : plan.action === "deleted-in-review" ? "deleted in review; left alone" : `${plan.action}${plan.changes.length ? ` (${plan.changes.map((c) => c.field).join(", ")})` : ""}${uploads.length ? `, upload ${uploads.join(" and ")}` : ""}`;
  if (head) log(`  ${job}/${plan.id}: ${head}`);
  for (const c of plan.conflicts) log(`    conflict ${c.field}: ${c.winner} wins (row ${short(c.row)}, file ${short(c.session)}, base ${short(c.base)})`);
}

export interface PushResult {
  jobs: JobPushPlan[];
  failed: string[];
}

/** Applies what each job's editing session changed since the last pull (three-way, per field), then pulls again. */
export async function push(opts: { job?: string; dryRun?: boolean; log: Log }): Promise<PushResult> {
  const { log } = opts;
  const result: PushResult = { jobs: [], failed: [] };
  const jobs = opts.job ? [opts.job] : (await listJobs()).sort();
  for (const job of jobs) {
    const session = await readJsonFile<ReelManifest>(manifestPath(job)).catch(() => null);
    if (!session) {
      if (opts.job) log(`${job}: no review.json`);
      continue;
    }
    const base = await readJsonFile<ReelManifest>(manifestPath(job, BASE_FILE));
    if (!base) {
      log(`${job}: no review.base.json; run reel:sync pull first (or the migration). Nothing pushed.`);
      continue;
    }
    try {
      const scope = await ownerScopeBySlug(session.brand);
      const rowMap = await rowsOfJob(scope, job);
      const cuts = await rowCuts([...rowMap.values()]);
      const plan = planJobPush(base, session, cuts);
      result.jobs.push(plan);
      log(`${job}${opts.dryRun ? " (dry run)" : ""}:`);
      for (const cutPlan of plan.cuts) {
        const sessionCut = session.cuts.find((c) => c.id === cutPlan.id)!;
        const row = cuts.get(cutPlan.id)?.row;
        // The files as they will be after the push: the session's path when its change applies, the row's otherwise.
        const pathOf = (which: "preview" | "final") => (cutPlan.action === "create" || cutPlan.changes.some((c) => c.field === which) ? sessionCut[which] : row?.cut.local?.[which]);
        const stamps = await stampsOf(job, { preview: pathOf("preview") ?? "", final: pathOf("final") });
        const uploads = cutPlan.action === "create" || cutPlan.action === "deleted-in-review" ? [] : (["preview", "final"] as const).filter((w) => needsUpload(pathOf(w), stamps[w], row?.cut.local, Boolean(row?.cut.cloudStale?.[w]), w));
        describe(cutPlan, cutPlan.action === "create" ? ["preview", ...(sessionCut.final && sessionCut.final !== sessionCut.preview ? ["final"] : [])] : uploads, log, job);
        if (opts.dryRun) continue;
        try {
          if (cutPlan.action === "create") {
            const made = await createLocalRow(scope, job, newRowCut(sessionCut, cutPlan.changes));
            if (made.final && !made.final.ok) log(`    final not uploaded: ${made.final.error}`);
          } else if (cutPlan.action === "update" && row) {
            const baseCut = base.cuts.find((c) => c.id === cutPlan.id);
            await setRowCut(scope, row.id, (stored, locked) => {
              // Planned again against the locked row, so a change made meanwhile is not overwritten.
              const fresh = planCutPush({ base: baseCut, session: sessionCut, row: manifestCutOf(locked) });
              if (fresh.changes.length === 0) return null;
              const applied = applyChanges(stored, fresh.changes);
              return { cut: applied.cut, droppedKey: applied.droppedFinalKey };
            });
          }
          for (const which of uploads) {
            const up = await pushLocalFile(scope, row!.id, which);
            if (!up.ok) log(`    ${which} not uploaded (recorded as behind): ${up.error}`);
          }
        } catch (err) {
          log(`    FAILED ${(err as Error).message}`);
          result.failed.push(`${job}/${cutPlan.id}`);
        }
      }
      for (const id of plan.removed) log(`  ${job}/${id}: no longer in review.json; NOT deleted from review (delete it in the app if it should go)`);
      if (opts.dryRun) continue;
      // Refresh the file and its base from the rows, unless a cut failed: then the session's file is left as it is to push again.
      if (result.failed.some((f) => f.startsWith(`${job}/`))) log(`  ${job}: not refreshed because a cut failed; fix it and push again`);
      else await pull({ job, force: true, log: (line) => log(`  refresh ${line}`) });
    } catch (err) {
      log(`${job}: FAILED ${(err as Error).message}`);
      result.failed.push(job);
    }
  }
  return result;
}
