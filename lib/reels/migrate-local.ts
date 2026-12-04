/**
 * The one-time move of the owner's local review state into `reel_cuts` rows (scripts/migrate-local-review.ts).
 * Decisions: ./migrate-plan.ts. This reads every job's review.json, prints one line per cut, and with `go`
 * writes the rows, uploads the files that are not in the cloud yet, then pulls so review.json matches.
 */
import { readManifest, listJobs, type ReelCut } from "./store";
import { createLocalRow, ownerScopeBySlug, rowsOfJob, setRowCut, sizesOfKeys, stampsOf, type OwnerScope } from "./local-rows";
import { newRowCut, planCutMigration, planFile, type FileStep } from "./migrate-plan";
import { pull, type Log } from "./reel-sync";
import { pushLocalFile } from "./stores/cloud-file";
import { applyChanges } from "./sync-plan";

export interface MigrateSummary {
  cuts: number;
  byAction: Record<string, number>;
  uploads: number;
  uploadBytes: number;
  kept: number;
  failed: string[];
}

const mb = (bytes: number) => (bytes / 1024 ** 2).toFixed(1);

export async function migrate(opts: { go: boolean; job?: string; log: Log }): Promise<MigrateSummary> {
  const { log } = opts;
  const summary: MigrateSummary = { cuts: 0, byAction: {}, uploads: 0, uploadBytes: 0, kept: 0, failed: [] };
  const scopes = new Map<string, Promise<OwnerScope>>();
  const jobs = opts.job ? [opts.job] : (await listJobs()).sort();
  log("job | cut | disk stage | row | action | fields | preview | final");
  for (const job of jobs) {
    const manifest = await readManifest(job);
    if (!manifest) continue;
    let scope: OwnerScope;
    try {
      if (!scopes.has(manifest.brand)) scopes.set(manifest.brand, ownerScopeBySlug(manifest.brand));
      scope = await scopes.get(manifest.brand)!;
    } catch (err) {
      log(`${job} | FAILED: ${(err as Error).message}`);
      summary.failed.push(job);
      continue;
    }
    const rows = await rowsOfJob(scope, job);
    const listed = new Set(manifest.cuts.map((c) => c.id));
    const entries: Array<{ disk: ReelCut; onDeletedList: boolean }> = [
      ...manifest.cuts.map((disk) => ({ disk, onDeletedList: false })),
      ...(manifest.deleted ?? []).filter((d) => !listed.has(d.id)).map((disk) => ({ disk, onDeletedList: true })),
    ];
    for (const { disk, onDeletedList } of entries) {
      summary.cuts++;
      const label = `${job}/${disk.id}`;
      try {
        const row = rows.get(disk.id) ?? null;
        const plan = planCutMigration({ disk, onDeletedList, row });
        const stamps = await stampsOf(job, disk);
        const sizes = await sizesOfKeys([row?.cut.preview ?? "", row?.cut.final ?? ""]);
        const sizeOf = (key: string | undefined) => (key ? sizes.get(key) ?? null : null);
        const fileStep = (which: "preview" | "final"): FileStep =>
          plan.action === "skip" || plan.action === "mark-deleted" || (plan.action === "none" && onDeletedList)
            ? "none"
            : plan.action === "create"
              ? (disk[which] && stamps[which] ? (which === "final" && disk.final === disk.preview ? "none" : "upload") : disk[which] ? "missing" : "none")
              : planFile({ which, path: disk[which], stamp: stamps[which], local: row?.cut.local, rowCut: row?.cut ?? null, keySize: sizeOf(which === "preview" ? row?.cut.preview : row?.cut.final) });
        const steps = { preview: fileStep("preview"), final: fileStep("final") };
        if (plan.action === "create" && steps.preview === "missing") {
          plan.action = "skip";
          plan.reason = "preview file missing on disk";
        }
        summary.byAction[plan.action] = (summary.byAction[plan.action] ?? 0) + 1;
        summary.kept += plan.kept.length;
        const fields = plan.changes.map((c) => c.field).join(",") || "-";
        log(`${job} | ${disk.id} | ${disk.stage} | ${row ? `${row.status}/${row.cut.stage}` : "none"} | ${plan.action}${plan.reason ? ` (${plan.reason})` : ""} | ${fields} | ${steps.preview} | ${steps.final}`);
        for (const k of plan.kept) log(`    kept row ${k.field}: ${k.why} (row ${JSON.stringify(k.row)?.slice(0, 60)}, disk ${JSON.stringify(k.disk)?.slice(0, 60)})`);
        for (const which of ["preview", "final"] as const) {
          if (steps[which] === "upload") {
            summary.uploads++;
            summary.uploadBytes += stamps[which]?.size ?? 0;
          }
        }
        if (!opts.go || plan.action === "skip") continue;

        if (plan.action === "create") {
          const made = await createLocalRow(scope, job, newRowCut(disk, plan.changes));
          if (made.final && !made.final.ok) throw new Error(`row made, final not uploaded: ${made.final.error}`);
          continue;
        }
        if (!row) continue;
        const adopt = (["preview", "final"] as const).filter((w) => steps[w] === "adopt");
        if (plan.changes.length || adopt.length || steps.final === "drop" || plan.action === "mark-deleted") {
          await setRowCut(scope, row.id, (stored) => {
            const applied = applyChanges(stored, plan.changes).cut;
            for (const w of adopt) applied.local = { ...applied.local, uploaded: { ...applied.local?.uploaded, [w]: { path: disk[w]!, ...stamps[w]! } } };
            // The stand-in final is the preview's own key, so nothing goes to history.
            if (steps.final === "drop") {
              delete applied.final;
              delete applied.finalMediaId;
            }
            if (plan.action === "mark-deleted") return { cut: applied, status: "deleted" as const };
            return { cut: applied };
          }, { touch: plan.changes.length > 0 });
        }
        if (plan.action === "mark-deleted") continue;
        for (const which of ["preview", "final"] as const) {
          if (steps[which] !== "upload") continue;
          const up = await pushLocalFile(scope, row.id, which);
          if (!up.ok) throw new Error(`${which} not uploaded: ${up.error}`);
        }
      } catch (err) {
        log(`    FAILED ${label}: ${(err as Error).message}`);
        summary.failed.push(label);
      }
    }
  }
  log(`\n${opts.go ? "Migrated" : "Would migrate"} ${summary.cuts} cut(s): ${Object.entries(summary.byAction).map(([a, n]) => `${a} ${n}`).join(", ") || "nothing"}`);
  log(`Files to upload: ${summary.uploads} (${mb(summary.uploadBytes)} MB). Row values kept over disk: ${summary.kept}. Failed: ${summary.failed.length}.`);
  for (const f of summary.failed) log(`  failed ${f}`);
  log(opts.go ? "\nPulling so review.json matches the rows:" : "\nThen a pull would write (dry run):");
  const pulled = await pull({ job: opts.job, dryRun: !opts.go, log: (line) => log(`  ${line}`) });
  summary.failed.push(...pulled.failed.map((j) => `pull ${j}`));
  return summary;
}
