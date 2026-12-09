/**
 * Loads a posting plan onto the brand's cuts in Final review: each row's date, time, place and collaborators become
 * the cut's `plan` (the Plan page, /instagram/plan). Nothing is scheduled; "Schedule all" on that page does that.
 *
 * Usage:
 *   npx tsx scripts/load-plan.ts <brand-slug> <plan.json> [--dry-run] [--env <file>]
 *
 *   <plan.json>  { rows: [{ date: "YYYY-MM-DD", time: "HH:MM", id: <reel_cuts id>, title, place: G|C|R|T, season, tags, note }] }
 *   --dry-run    says what it would write and which rows it cannot use; writes nothing.
 * A row whose cut is missing, not in Final review, or whose plan breaks a rule is listed and skipped.
 * Exits non-zero when any row was skipped.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { startCli } from "./lib/cli-env";

const USAGE = "Usage: load-plan.ts <brand-slug> <plan.json> [--dry-run] [--env <file>]";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  startCli(argv);
  const dryRun = argv.includes("--dry-run");
  const [slug, file, ...extra] = argv.filter((a) => a !== "--dry-run");
  if (!slug || !file || extra.length) throw new Error(USAGE);

  const { and, eq, inArray } = await import("drizzle-orm");
  const { db, schema } = await import("@/lib/db");
  const { parsePlanFile, planFromRow } = await import("@/lib/reels/load-plan");
  const { effectiveStage, postStates, updateUploadedCut } = await import("@/lib/reels/stores/cloud");
  const { applyPlan } = await import("@/lib/reels/stores/review");

  const rows = parsePlanFile(JSON.parse(readFileSync(resolve(file), "utf8")));
  const [brand] = await db.select({ id: schema.brands.id, workspaceId: schema.brands.workspaceId, name: schema.brands.name }).from(schema.brands).where(eq(schema.brands.slug, slug)).limit(2);
  if (!brand) throw new Error(`no brand "${slug}"`);
  const scope = { workspaceId: brand.workspaceId, brandId: brand.id, slug };

  const ids = [...new Set(rows.map((r) => r.id).filter((id) => UUID.test(id)))];
  const cuts = ids.length
    ? await db.select().from(schema.reelCuts).where(and(inArray(schema.reelCuts.id, ids), eq(schema.reelCuts.brandId, brand.id), eq(schema.reelCuts.workspaceId, brand.workspaceId), eq(schema.reelCuts.status, "ready")))
    : [];
  const byId = new Map(cuts.map((c) => [c.id, c]));
  const states = await postStates(brand.id, cuts.map((c) => c.cut.postId ?? ""));

  const missing: string[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  let updated = 0;
  for (const row of rows) {
    const name = `${row.date} ${row.time} ${row.id} "${row.title ?? ""}"`;
    const cut = byId.get(row.id);
    if (!cut) { missing.push(name); continue; }
    if (seen.has(row.id)) { skipped.push(`${name}: the same cut is in the file twice (the first row is kept)`); continue; }
    seen.add(row.id);
    const stage = effectiveStage(cut.cut, states);
    if (stage !== "final_review") { skipped.push(`${name}: not in Final review (${stage})`); continue; }
    const planned = planFromRow(row, cut.cut.kind);
    if (!planned.ok) { skipped.push(`${name}: ${planned.problem}`); continue; }
    if (!dryRun) await updateUploadedCut(scope, cut.id, (c) => applyPlan(c, planned.plan));
    updated += 1;
  }

  console.log(`${brand.name} (${slug}): ${rows.length} row(s) in ${file}`);
  console.log(`${dryRun ? "Would update" : "Updated"} ${updated} cut(s).`);
  if (missing.length) console.log(`\nNot found for this brand (${missing.length}):\n  ${missing.join("\n  ")}`);
  if (skipped.length) console.log(`\nSkipped (${skipped.length}):\n  ${skipped.join("\n  ")}`);
  return missing.length || skipped.length ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
