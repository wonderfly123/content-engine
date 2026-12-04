/** The importer's end-of-run email: counts, the first 20 failures with their reasons, and the command to run again. Pure. */
import type { ImportArgs } from "./args";
import type { RetagReport, RunReport } from "./report";
import { usd } from "./report";

const q = (s: string) => (/^[A-Za-z0-9_./:=@+-]+$/.test(s) ? s : `"${s.replace(/(["\\$`])/g, "\\$1")}"`);

/** The command that continues the run (the same options; finished files are skipped by the importer itself). */
export function retryCommand(a: ImportArgs): string {
  const parts = ["npx tsx --env-file=.env.local scripts/import-library.ts"];
  if (a.dir) parts.push("--dir", q(a.dir));
  parts.push("--brand", q(a.brand));
  if (a.configPath) parts.push("--config", q(a.configPath));
  if (a.onlyPrefix) parts.push("--only-prefix", q(a.onlyPrefix));
  if (a.retag) parts.push("--retag");
  if (a.retagFailed) parts.push("--retag-failed");
  if (a.includeDeleted) parts.push("--include-deleted");
  if (a.limit) parts.push("--limit", String(a.limit));
  if (a.frames === "cloud") parts.push("--frames", "cloud", "--max-files", String(a.maxFiles));
  parts.push("--max-cost", String(a.maxCostUsd), "--execute");
  return parts.join(" ");
}

export interface SummaryMail {
  subject: string;
  lines: string[];
}

export function importSummaryEmail(r: RunReport, a: ImportArgs, stop?: string): SummaryMail | null {
  if (r.failed.length === 0 && !r.stoppedByCost && !stop) return null;
  return {
    subject: `[Nekter] Import ${stop ? "stopped" : r.failed.length ? "finished with failures" : "stopped at the cost ceiling"}: ${a.brand}`,
    lines: [
      `Brand: ${a.brand}`,
      `Imported ${r.imported} of ${r.attempted} attempted; ${r.failed.length} failed; ${r.tagFailed} filed but not tagged; tagging spend ${usd(r.spentUsd)}.`,
      ...(stop ? [`Stopped: ${stop}`] : []),
      ...(r.stoppedByCost ? [`Stopped at the cost ceiling with ${r.notReached} files not reached.`] : []),
      "",
      ...r.failed.slice(0, 20).map((f) => `- ${f.rel}: ${f.error}`),
      ...(r.failed.length > 20 ? [`...and ${r.failed.length - 20} more (use --report to save all).`] : []),
      "",
      "To continue (finished files are skipped):",
      retryCommand(a),
    ],
  };
}

export function retagSummaryEmail(r: RetagReport, a: ImportArgs): SummaryMail | null {
  if (r.failed === 0 && !r.stoppedByCost) return null;
  return {
    subject: `[Nekter] Re-tag ${r.stoppedByCost ? "stopped at the cost ceiling" : "finished with failures"}: ${a.brand}`,
    lines: [`Brand: ${a.brand}`, `${r.retagged} re-tagged, ${r.failed} failed, ${r.notReached} not reached; spend ${usd(r.spentUsd)}.`, "", "To continue (assets already tagged with the current prompt are skipped):", retryCommand(a)],
  };
}
