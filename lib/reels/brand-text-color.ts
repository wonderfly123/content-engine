/**
 * A brand's default colour for opening text and captions (brands.settings_json `textColor`, a palette name). Used
 * wherever a cut has no colour of its own: a colour stored on the cut always wins. A brand without one keeps yellow.
 * Server only (reads the database); the pure rules are in ./text-style.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { brands } from "@/lib/db/schema";
import { brandTextColor, isTextColor, textPalette, type TextPalette } from "./text-style";

/** The brand's own default colour name, or undefined when it has none. */
export async function brandDefaultTextColor(brandId: string, q: Pick<typeof db, "select"> = db): Promise<string | undefined> {
  const [row] = await q.select({ settings: brands.settingsJson }).from(brands).where(eq(brands.id, brandId)).limit(1);
  return brandTextColor(row?.settings);
}

/** The palette for a brand's cuts, with the brand's default colour as its fallback. */
export async function brandTextPalette(brandId: string, slug?: string | null, q: Pick<typeof db, "select"> = db): Promise<TextPalette> {
  return textPalette(slug, await brandDefaultTextColor(brandId, q));
}

/** Sets (a palette name) or clears (null) the brand's default text colour. Throws for a name that is not in the palette. */
export async function setBrandTextColor(brandId: string, color: string | null): Promise<void> {
  if (color !== null && !isTextColor(color)) throw new Error("Pick one of the colours shown.");
  await db
    .update(brands)
    .set({
      settingsJson: color === null
        ? sql`coalesce(${brands.settingsJson}, '{}'::jsonb) - 'textColor'`
        : sql`coalesce(${brands.settingsJson}, '{}'::jsonb) || jsonb_build_object('textColor', ${color}::text)`,
      updatedAt: new Date(),
    })
    .where(eq(brands.id, brandId));
}
