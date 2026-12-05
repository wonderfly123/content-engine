/** Plain-text reports for the import script: the dry-run plan and the final summary. Pure. */
import type { ImportPlan, SkipReason } from "./plan";
import { countSkips } from "./plan";

export const gib = (bytes: number): string => `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
export const usd = (n: number): string => `$${n.toFixed(n < 1 ? 4 : 2)}`;

const SKIP_TEXT: Record<SkipReason, string> = {
  already_imported: "already imported",
  duplicate: "identical to another file of the same event (not imported twice)",
  not_selected: "outside --only-prefix",
  no_event: "not inside an event folder",
  over_limit: "over --limit",
  deleted_in_app: "deleted in the app earlier, by path or by contents (not imported again; --include-deleted brings them back)",
  in_library: "already in the library (same file)",
};

export function formatPlan(
  plan: ImportPlan,
  ctx: { config: string; dir: string; brand: string; ignored: Record<string, number>; dbChecked: boolean; maxCostUsd: number; defaultStorageBytes: number },
): string {
  const t = plan.totals;
  const lines: string[] = [];
  lines.push("DRY RUN: nothing was uploaded, filed or tagged.", `Folder: ${ctx.dir}`, `Brand:  ${ctx.brand}`, `Config: ${ctx.config}`, "");
  lines.push(`Would import ${t.files} files (${t.images} photos, ${t.videos} videos${t.logos + t.graphics ? `, ${t.logos} logos, ${t.graphics} graphics` : ""}), ${gib(t.bytes)}.`);
  lines.push(
    `Estimated tagging cost: ${usd(t.estimatedTagUsd)} (Claude Haiku 4.5; ceiling for the run ${usd(ctx.maxCostUsd)}${t.estimatedTagUsd > ctx.maxCostUsd ? ", LOWER than the estimate: raise --max-cost or run in batches" : ""}).`,
  );
  if (!ctx.dbChecked) lines.push("Already-imported files were NOT checked (a dry run never touches the database). Add --check-db to read which are done (by path, and by contents: the same file under another path); the real run always skips them.");
  if (t.bytes > ctx.defaultStorageBytes) lines.push(`Storage: this is more than the default ${gib(ctx.defaultStorageBytes)} organization allowance. The real run reads the organization's actual allowance first and stops if the files do not fit.`);
  lines.push("");
  const skips = countSkips(plan.skipped);
  const skipLines = (Object.keys(skips) as SkipReason[]).filter((k) => skips[k] > 0).map((k) => `  ${skips[k]} ${SKIP_TEXT[k]}`);
  const ignored = Object.entries(ctx.ignored).sort((a, b) => b[1] - a[1]).map(([why, n]) => `  ${n} ${why}`);
  if (skipLines.length || ignored.length) lines.push("Skipped:", ...skipLines, ...ignored, "");
  lines.push(`Sections: ${fmt(plan.sections)}`, `Capture sources: ${fmt(plan.sources)}`);
  const kinds = [`${t.images} image`, `${t.videos} video`, ...(t.logos ? [`${t.logos} logo`] : []), ...(t.graphics ? [`${t.graphics} graphic`] : [])];
  lines.push(`Kinds: ${kinds.join(", ")}`, "");
  lines.push("Events (after merging duplicate folders; month and date from capture times when known):");
  for (const e of plan.byEvent) {
    const when = e.eventDate ?? e.month;
    lines.push(`  ${when}  ${e.name}: ${e.files} files, ${gib(e.bytes)}${e.from === "folder" ? " (month from folder name: no capture times)" : ""}`);
  }
  return lines.join("\n");
}

const fmt = (o: Record<string, number>): string => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", ") || "none";

export interface RunReport {
  attempted: number;
  imported: number;
  tagged: number;
  tagFailed: number;
  uploadedBytes: number;
  skippedExisting: number;
  failed: Array<{ rel: string; error: string }>;
  stoppedByCost: boolean;
  notReached: number;
  eventsCreated: number;
  eventFactsFilled: number;
  /** Files left out because another file of the same event has the same bytes. */
  duplicatesSkipped: number;
  /** Files left out because they were deleted in the app earlier (or are identical to one that was). */
  deletedSkipped: number;
  /** Files left out because the library already has a file with the same contents (MD5) under another path. */
  inLibrarySkipped: number;
  /** --frames=cloud: videos sent to the frames container (the app tags them when their pictures are back). */
  framesQueued?: number;
  /** --frames=cloud: videos left for another run because --max-files was reached. */
  framesCapped?: number;
  spentUsd: number;
  seconds: number;
}

export function formatRun(r: RunReport): string {
  const lines = [
    "IMPORT FINISHED",
    `  imported:        ${r.imported} of ${r.attempted} attempted (${gib(r.uploadedBytes)} uploaded)`,
    `  tagged:          ${r.tagged}${r.tagFailed ? `, ${r.tagFailed} failed tagging (filed untagged; run again with --retag-failed)` : ""}`,
    `  already done:    ${r.skippedExisting}`,
    `  duplicates left out: ${r.duplicatesSkipped}`,
    `  ${r.deletedSkipped} deleted in the app earlier (not imported again)`,
    `  ${r.inLibrarySkipped} already in the library (same file under another path, not imported again)`,
    `  events made:     ${r.eventsCreated} (client and type suggested for ${r.eventFactsFilled})`,
    `  failed files:    ${r.failed.length}`,
    `  tagging spend:   ${usd(r.spentUsd)}`,
    `  time:            ${Math.round(r.seconds)}s`,
  ];
  if (r.framesQueued !== undefined) lines.push(...cloudLines(r.framesQueued, r.framesCapped ?? 0));
  if (r.stoppedByCost) lines.push(`  STOPPED at the cost ceiling with ${r.notReached} files not reached. Run the same command again to continue (raise --max-cost if needed).`);
  for (const f of r.failed.slice(0, 30)) lines.push(`  FAILED ${f.rel}: ${f.error}`);
  if (r.failed.length > 30) lines.push(`  ...and ${r.failed.length - 30} more (use --report to save all).`);
  return lines.join("\n");
}

/** What a --frames=cloud run hands to the container, and what it left for the next run. */
function cloudLines(queued: number, capped: number): string[] {
  const lines = [`  sent for frames: ${queued} videos (the app tags each when its pictures are back; spend counted at the estimate)`];
  if (capped > 0) lines.push(`  ${capped} videos left for the next run: --max-files was reached. Run the same command again to continue.`);
  return lines;
}

export interface RetagReport {
  selected: number;
  retagged: number;
  failed: number;
  skippedCurrent: number;
  skippedOther: number;
  stoppedByCost: boolean;
  notReached: number;
  spentUsd: number;
  estimatedUsd: number;
  /** --frames=cloud: finished videos with no stored picture sent to the frames container. */
  framesQueued?: number;
  framesCapped?: number;
  seconds: number;
}

export function formatRetag(r: RetagReport, executed: boolean): string {
  const lines = [
    executed ? "RETAG FINISHED" : "RETAG DRY RUN: nothing was tagged or written.",
    `  to tag again:        ${r.selected}${executed ? ` (${r.retagged} done, ${r.failed} failed)` : ""}`,
    `  already current:     ${r.skippedCurrent} (tagged with this prompt and tag list)`,
    `  not selected:        ${r.skippedOther} (other prefix, over --limit, logos)`,
    executed ? `  tagging spend:       ${usd(r.spentUsd)}` : `  estimated cost:      ${usd(r.estimatedUsd)}`,
  ];
  if (executed && r.framesQueued !== undefined) lines.push(...cloudLines(r.framesQueued, r.framesCapped ?? 0));
  if (r.stoppedByCost) lines.push(`  STOPPED at the cost ceiling with ${r.notReached} not reached. Run the same command again to continue; those done are skipped.`);
  return lines.join("\n");
}
