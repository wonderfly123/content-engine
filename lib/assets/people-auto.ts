/**
 * Writes what the face matcher (scripts/people-match, run by scripts/people-backfill.ts) found: for one brand, which of
 * its people are in which of its assets, and for videos when they are on screen.
 *
 * Rules, in order:
 *   - Only the brand's own assets and people are written; anything else is skipped (the same never-cross-brands
 *     guarantee as lib/assets/people.ts).
 *   - A rejected row (someone took the person off by hand) is never touched, so the person never comes back.
 *   - A hand tag (source person) is never changed or downgraded: only its similarity and on-screen times are filled in.
 *   - An automatic row the matcher no longer finds (for a person it looked for) is removed.
 *   - Every asset looked at gets assets.people_matched_at, so a re-run can skip it.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { assetPeople, assets, brandPeople, type AssetPersonSource, type AssetPersonStatus } from "@/lib/db/schema";
import { brandAssetIds } from "./people";
import type { TimeRange } from "./people-ranges";

export interface AutoMatch {
  personId: string;
  /** tagged at or above the match threshold; suggested in the "maybe" band. */
  status: "tagged" | "suggested";
  confidence: number;
  /** Videos: when the person is on screen; null for photos. */
  ranges: TimeRange[] | null;
  secondsOnScreen: number | null;
}

export interface AutoAssetResult {
  assetId: string;
  matches: AutoMatch[];
}

export interface ExistingTag {
  assetId: string;
  personId: string;
  source: AssetPersonSource;
  status: AssetPersonStatus;
}

export type AutoAction = "add" | "update_auto" | "fill_hand_tag" | "keep_rejected";

export interface AutoPlan {
  /** Rows to insert or update (never a rejected one). */
  writes: Array<AutoMatch & { assetId: string; action: Exclude<AutoAction, "keep_rejected"> }>;
  /** Automatic rows the matcher no longer finds. */
  clears: Array<{ assetId: string; personId: string }>;
  /** Matches left alone because the person was taken off by hand. */
  rejectedKept: number;
}

/**
 * What writing these results would do, given the rows already there. Pure. `checked` are the people the matcher looked
 * for: only their automatic rows can be cleared.
 */
export function planAutoMatches(existing: readonly ExistingTag[], results: readonly AutoAssetResult[], checked: ReadonlySet<string>): AutoPlan {
  const key = (a: string, p: string) => `${a}:${p}`;
  const now = new Map(existing.map((e) => [key(e.assetId, e.personId), e]));
  const plan: AutoPlan = { writes: [], clears: [], rejectedKept: 0 };
  const found = new Set<string>();
  for (const r of results) {
    for (const m of r.matches) {
      const k = key(r.assetId, m.personId);
      if (found.has(k)) continue;
      found.add(k);
      const before = now.get(k);
      if (before?.status === "rejected") plan.rejectedKept += 1;
      else plan.writes.push({ ...m, assetId: r.assetId, action: !before ? "add" : before.source === "person" ? "fill_hand_tag" : "update_auto" });
    }
  }
  const lookedAt = new Set(results.map((r) => r.assetId));
  for (const e of existing) {
    if (e.source === "auto" && e.status !== "rejected" && lookedAt.has(e.assetId) && checked.has(e.personId) && !found.has(key(e.assetId, e.personId))) {
      plan.clears.push({ assetId: e.assetId, personId: e.personId });
    }
  }
  return plan;
}

export interface AutoWriteResult {
  plan: AutoPlan;
  /** Assets written (people_matched_at set). */
  assets: number;
  /** Asset ids that are not the brand's: nothing was written for them. */
  skippedAssets: string[];
  /** Person ids that are not the brand's: dropped from the results. */
  skippedPeople: string[];
}

/**
 * Plans and (unless `dryRun`) writes one batch of matcher results for a brand, in one transaction. `checked` are the
 * people the matcher looked for in these assets.
 */
export async function upsertAutoMatches(
  brandId: string,
  results: readonly AutoAssetResult[],
  checked: readonly string[],
  opts: { matchedAt?: Date; dryRun?: boolean } = {},
): Promise<AutoWriteResult> {
  const matchedAt = opts.matchedAt ?? new Date();
  const named = [...new Set([...checked, ...results.flatMap((r) => r.matches.map((m) => m.personId))])];
  const people = named.length
    ? new Set((await db.select({ id: brandPeople.id }).from(brandPeople).where(and(eq(brandPeople.brandId, brandId), inArray(brandPeople.id, named)))).map((r) => r.id))
    : new Set<string>();
  const ownAssets = new Set(await brandAssetIds(brandId, results.map((r) => r.assetId)));
  const kept = results
    .filter((r) => ownAssets.has(r.assetId))
    .map((r) => ({ assetId: r.assetId, matches: r.matches.filter((m) => people.has(m.personId)) }));
  const out = (plan: AutoPlan): AutoWriteResult => ({
    plan,
    assets: kept.length,
    skippedAssets: results.filter((r) => !ownAssets.has(r.assetId)).map((r) => r.assetId),
    skippedPeople: named.filter((id) => !people.has(id)),
  });
  if (kept.length === 0) return out({ writes: [], clears: [], rejectedKept: 0 });
  const ids = kept.map((r) => r.assetId);

  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ assetId: assetPeople.assetId, personId: assetPeople.personId, source: assetPeople.source, status: assetPeople.status })
      .from(assetPeople)
      .innerJoin(brandPeople, eq(brandPeople.id, assetPeople.personId))
      .where(and(inArray(assetPeople.assetId, ids), eq(brandPeople.brandId, brandId)));
    const plan = planAutoMatches(existing, kept, new Set(checked.filter((id) => people.has(id))));
    if (opts.dryRun) return out(plan);

    if (plan.writes.length > 0) {
      await tx
        .insert(assetPeople)
        .values(
          plan.writes.map((w) => ({
            assetId: w.assetId,
            personId: w.personId,
            source: "auto" as const,
            status: w.status,
            confidence: w.confidence,
            ranges: w.ranges,
            secondsOnScreen: w.secondsOnScreen,
            matchedAt,
          })),
        )
        .onConflictDoUpdate({
          target: [assetPeople.assetId, assetPeople.personId],
          set: {
            // A hand tag keeps its status; an automatic one follows the matcher.
            status: sql`CASE WHEN ${assetPeople.source} = 'auto' THEN excluded.status ELSE ${assetPeople.status} END`,
            confidence: sql`excluded.confidence`,
            ranges: sql`CASE WHEN ${assetPeople.source} = 'auto' THEN excluded.ranges ELSE coalesce(excluded.ranges, ${assetPeople.ranges}) END`,
            secondsOnScreen: sql`CASE WHEN ${assetPeople.source} = 'auto' THEN excluded.seconds_on_screen ELSE coalesce(excluded.seconds_on_screen, ${assetPeople.secondsOnScreen}) END`,
            matchedAt: sql`excluded.matched_at`,
          },
          // Taken off by hand since the plan was made: still never touched.
          setWhere: sql`${assetPeople.status} <> 'rejected'`,
        });
    }
    for (const c of plan.clears) {
      await tx
        .delete(assetPeople)
        .where(and(eq(assetPeople.assetId, c.assetId), eq(assetPeople.personId, c.personId), eq(assetPeople.source, "auto"), inArray(assetPeople.status, ["tagged", "suggested"])));
    }
    await tx.update(assets).set({ peopleMatchedAt: matchedAt }).where(and(eq(assets.brandId, brandId), inArray(assets.id, ids)));
    return out(plan);
  });
}
