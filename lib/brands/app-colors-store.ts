/**
 * Reads and writes brands.settings_json `appColors` with a jsonb merge, so no other setting is ever
 * clobbered. Server only; callers check access to the brand first.
 */
import { eq, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { brands } from "@/lib/db/schema";
import { MAX_FOUND_COLORS, readAppColors, usableAccent, type AppColors } from "./app-colors";
import { findSiteColors } from "./site-colors";

export interface BrandAppColors {
  appColors: AppColors | null;
  hasWebsite: boolean;
  websiteUrl: string | null;
}

export async function brandAppColors(brandId: string): Promise<BrandAppColors | null> {
  const [row] = await db.select({ settings: brands.settingsJson, websiteUrl: brands.websiteUrl }).from(brands).where(eq(brands.id, brandId)).limit(1);
  if (!row) return null;
  const websiteUrl = row.websiteUrl?.trim() || null;
  return { appColors: readAppColors(row.settings), hasWebsite: Boolean(websiteUrl), websiteUrl };
}

async function write(brandId: string, appColors: SQL): Promise<void> {
  await db
    .update(brands)
    .set({
      settingsJson: sql`coalesce(${brands.settingsJson}, '{}'::jsonb) || jsonb_build_object('appColors', ${appColors})`,
      updatedAt: new Date(),
    })
    .where(eq(brands.id, brandId));
}

/** The stored object with `patch` over it; the accent is dropped first, so "off" leaves none behind. */
const merged = (patch: Partial<AppColors>): SQL => sql`(coalesce(${brands.settingsJson} -> 'appColors', '{}'::jsonb) - 'accent') || ${JSON.stringify(patch)}::jsonb`;

/** The person's answer: an accent they keep (darkened if it would not show on white), or Nekter's colours. */
export async function saveColorChoice(brandId: string, choice: { status: "kept"; accent: string } | { status: "off" }): Promise<void> {
  await write(brandId, merged(choice.status === "kept" ? { status: "kept", accent: usableAccent(choice.accent) } : { status: "off" }));
}

/** Colours the person asked for from Settings: the best one is switched on, as their own choice. */
export async function saveRequestedColors(brandId: string, found: string[]): Promise<void> {
  const list = found.slice(0, MAX_FOUND_COLORS);
  if (!list.length) return;
  await write(brandId, merged({ status: "kept", accent: usableAccent(list[0]!), found: list }));
}

/**
 * Colours found by onboarding research: switched on and marked "suggested". A person who already
 * answered keeps their choice; only the offered swatches are refreshed.
 */
export async function saveSuggestedColors(brandId: string, found: string[]): Promise<void> {
  const list = found.slice(0, MAX_FOUND_COLORS);
  if (!list.length) return;
  const suggested = JSON.stringify({ status: "suggested", accent: usableAccent(list[0]!), found: list });
  await write(
    brandId,
    sql`case when ${brands.settingsJson} -> 'appColors' ->> 'status' in ('kept', 'off')
      then (${brands.settingsJson} -> 'appColors') || jsonb_build_object('found', ${JSON.stringify(list)}::jsonb)
      else ${suggested}::jsonb end`,
  );
}

/** Looks on the website while research runs. Returns what to save afterwards; never throws. */
export function lookForColors(websiteUrl: string | undefined, find: (url: string) => Promise<string[]> = findSiteColors): Promise<string[]> {
  if (!websiteUrl) return Promise.resolve([]);
  return Promise.resolve()
    .then(() => find(websiteUrl))
    .catch(() => []);
}
