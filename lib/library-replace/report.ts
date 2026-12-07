/** Plain-text reports for scripts/replace-asset-files.ts and remove-replaced-originals.ts. Pure. */
import type { Outcome, UndoOutcome } from "./execute";
import { SKIP_TEXT, type Plan, type SkipReason } from "./plan";
import type { RemovalItem, RemovalOutcome } from "./remove";

export const gb = (bytes: number): string => `${(bytes / 1e9).toFixed(2)} GB`;
const mb = (bytes: number | null): string => (bytes === null ? "?" : `${(bytes / 1e6).toFixed(1)} MB`);
const pct = (saving: number | null, current: number | null): string => (saving === null || !current ? "" : ` (${Math.round((saving / current) * 100)}%)`);

export interface Leftovers {
  originals: number;
  originalBytes: number;
  undoneCopies: number;
  undoneCopyBytes: number;
}

export function leftoverLines(l: Leftovers | null): string[] {
  if (!l) return ["Replaced originals still stored: not read (add --check-db)."];
  const lines = [`Replaced originals still stored in R2: ${l.originals} (${gb(l.originalBytes)}); not counted in the storage allowance; removed only by scripts/remove-replaced-originals.ts.`];
  if (l.undoneCopies) lines.push(`Copies left in R2 by --undo: ${l.undoneCopies} (${gb(l.undoneCopyBytes)}).`);
  return lines;
}

export function formatReplacePlan(plan: Plan, ctx: { dir: string; brand: string; dbChecked: boolean; ignored: Record<string, number>; notInFolder: string[]; leftovers: Leftovers | null }): string {
  const t = plan.totals;
  const lines = ["DRY RUN: nothing was uploaded or changed.", `Folder: ${ctx.dir}`, `Brand:  ${ctx.brand}`, ""];
  lines.push("asset id                              current      new          saving              resolution             flags / skip reasons");
  for (const i of plan.items) {
    const res = i.fromSize && i.toSize ? (i.fromSize === i.toSize ? i.toSize : `${i.fromSize} -> ${i.toSize}`) : (i.toSize ?? "?");
    const what = i.status === "skip" ? `SKIP: ${i.reasons.join(", ")}` : i.status === "already_replaced" ? "already replaced (follow-ups only)" : i.flags.join("; ");
    lines.push(`${i.id}  ${mb(i.currentBytes).padStart(10)}  ${mb(i.newBytes).padStart(10)}  ${`${mb(i.savingBytes)}${pct(i.savingBytes, i.currentBytes)}`.padStart(18)}  ${res.padEnd(21)}  ${what}`);
  }
  lines.push("");
  lines.push(`Would replace ${t.replace} originals: ${gb(t.currentBytes)} -> ${gb(t.newBytes)}, saving ${gb(t.savingBytes)}.${t.alreadyReplaced ? ` ${t.alreadyReplaced} already replaced (their follow-ups are retried).` : ""}`);
  if (plan.overLimit) lines.push(`${plan.overLimit} more would be replaced but are over --limit.`);
  if (!ctx.dbChecked) lines.push("The asset rows were NOT read (a dry run never touches the database): add --check-db to see every skip reason. --execute always checks them.");
  const skips = (Object.keys(plan.skips) as SkipReason[]).map((k) => `  ${plan.skips[k]} ${k}: ${SKIP_TEXT[k]}`);
  if (skips.length) lines.push(`Skipped ${t.skipped}:`, ...skips);
  if (ctx.notInFolder.length) lines.push(`Not in the folder (--only): ${ctx.notInFolder.join(", ")}`);
  const ignored = Object.entries(ctx.ignored).map(([ext, n]) => `${n} ${ext}`);
  if (ignored.length) lines.push(`Other files in copies/ (ignored): ${ignored.join(", ")}`);
  lines.push(...leftoverLines(ctx.leftovers));
  return lines.join("\n");
}

export interface RunSummary {
  replaced: number;
  alreadyReplaced: number;
  skipped: number;
  failed: number;
  bytesBefore: number;
  bytesAfter: number;
  uploaded: number;
  followUpsFailed: string[];
  followUpsPending: number;
}

export function summarise(outcomes: readonly Outcome[]): RunSummary {
  const s: RunSummary = { replaced: 0, alreadyReplaced: 0, skipped: 0, failed: 0, bytesBefore: 0, bytesAfter: 0, uploaded: 0, followUpsFailed: [], followUpsPending: 0 };
  for (const o of outcomes) {
    if (o.result === "skipped") s.skipped++;
    else if (o.result === "failed") s.failed++;
    else {
      if (o.result === "replaced") {
        s.replaced++;
        s.bytesBefore += o.oldBytes;
        s.bytesAfter += o.newBytes;
        if (o.uploaded) s.uploaded++;
      } else s.alreadyReplaced++;
      if (o.followUps.webCopy === "failed" || o.followUps.pictures === "failed") s.followUpsFailed.push(`${o.id}: ${o.followUps.error ?? "failed"}`);
    }
  }
  s.followUpsPending = s.followUpsFailed.length;
  return s;
}

export function formatRun(outcomes: readonly Outcome[], leftovers: Leftovers | null): string {
  const s = summarise(outcomes);
  const lines = [
    `Replaced ${s.replaced} originals (${s.uploaded} uploaded this run): ${gb(s.bytesBefore)} -> ${gb(s.bytesAfter)}, saving ${gb(s.bytesBefore - s.bytesAfter)}.`,
    `${s.alreadyReplaced} already replaced earlier (follow-ups checked), ${s.skipped} skipped, ${s.failed} failed.`,
  ];
  for (const o of outcomes) if (o.result === "skipped") lines.push(`  skipped ${o.id}: ${o.reasons.join("; ")}`);
  for (const o of outcomes) if (o.result === "failed") lines.push(`  FAILED ${o.id} at ${o.step}: ${o.error} (the asset is unchanged; run again)`);
  if (s.followUpsFailed.length) lines.push(`Follow-ups failed (retried by the next run of the same command): ${s.followUpsFailed.length}`, ...s.followUpsFailed.map((f) => `  ${f}`));
  lines.push("The originals are still in R2: undo with --undo --only <ids>; remove them only with scripts/remove-replaced-originals.ts.");
  lines.push(...leftoverLines(leftovers));
  return lines.join("\n");
}

export function formatUndo(outcomes: readonly UndoOutcome[], executed: boolean): string {
  const lines = [executed ? "UNDO:" : "UNDO DRY RUN (database read only; the original's presence in R2 is checked at --execute):"];
  for (const o of outcomes) {
    if (o.result === "refused") lines.push(`  refused ${o.id}: ${o.reason}`);
    else if (o.result === "failed") lines.push(`  FAILED ${o.id}: ${o.error}`);
    else lines.push(`  ${o.result === "undone" ? "undone" : "would undo"} ${o.id}${o.followUps?.error ? ` (follow-up: ${o.followUps.error})` : ""}`);
  }
  return lines.join("\n");
}

export function formatRemovalPlan(items: readonly RemovalItem[]): string {
  const lines = ["DRY RUN: nothing was removed. Each listed asset:"];
  let bytes = 0;
  for (const i of items) {
    if (!i.refusal) bytes += i.oldSizeBytes ?? 0;
    lines.push(
      `  ${i.assetId}  ${i.refusal ? `REFUSED: ${i.refusal}` : "would remove"}` +
        (i.oldKey ? `\n      old ${i.oldKey} (${mb(i.oldSizeBytes)}), replaced ${i.replacedAt?.toISOString() ?? "?"}; new file present: ${i.newPresent ? "yes" : "no"}; asset points at it: ${i.pointsAtNew ? "yes" : "no"}` : ""),
    );
  }
  lines.push(`Would remove ${items.filter((i) => !i.refusal).length} originals (${gb(bytes)}); refused ${items.filter((i) => i.refusal).length}. Removing cannot be undone.`);
  return lines.join("\n");
}

export function formatRemoval(outcomes: readonly RemovalOutcome[]): string {
  const removed = outcomes.filter((o): o is Extract<RemovalOutcome, { result: "removed" }> => o.result === "removed");
  const lines = [`Removed ${removed.length} originals (${gb(removed.reduce((n, o) => n + o.bytes, 0))}).`];
  for (const o of outcomes) if (o.result === "refused") lines.push(`  refused ${o.assetId}: ${o.reason}`);
  for (const o of outcomes) if (o.result === "failed") lines.push(`  FAILED ${o.assetId}: ${o.error}`);
  return lines.join("\n");
}
