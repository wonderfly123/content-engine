/**
 * Small pieces every feature tool file shares: the record-belongs-to-this-brand check, a cap for long
 * text, and a page cap. Tools return compact JSON a model can read, so long text is cut and flagged
 * and lists say when more exist.
 */
import { z } from "zod";
import { AccessError, requireOwned, type BrandAccess, type BrandOwnedTable } from "@/lib/auth/workspace";
import type { ToolContext } from "../run-tool";

/** Looks a record up by id and answers with the access the caller has to it (what `requireOwned` is). */
export type OwnedCheck = (table: BrandOwnedTable, id: unknown) => Promise<BrandAccess>;

/**
 * A record (asset, draft, post, brief) the caller may use through THIS call's brand.
 *
 * The workspace switch was checked for the `brand` argument only. `requireOwned` alone would also
 * accept a record of another brand the caller can reach, possibly in a workspace where Claude is
 * switched off. So the record's brand must be the call's brand; anything else answers 404, the same
 * as a record that does not exist.
 */
export async function requireBrandRecord(
  ctx: Pick<ToolContext, "brand">,
  table: BrandOwnedTable,
  id: unknown,
  owned: OwnedCheck = requireOwned,
): Promise<BrandAccess> {
  if (!ctx.brand) throw new AccessError(404, "Not found.");
  const access = await owned(table, id);
  if (access.brandId !== ctx.brand.id) throw new AccessError(404, "Not found.");
  return access;
}

/** A record id argument. */
export const idArg = (what: string) => z.string().uuid().describe(`The ${what}'s id.`);

/** How many rows a list tool may return, and the paging arguments that go with it. */
export const MAX_PAGE = 50;
export const pagingArgs = {
  limit: z.number().int().min(1).max(MAX_PAGE).optional().describe(`How many to return (default 20, at most ${MAX_PAGE}).`),
  offset: z.number().int().min(0).max(100_000).optional().describe("How many to skip, for the next page."),
};

export function pageOf(args: { limit?: number; offset?: number }): { limit: number; offset: number } {
  return { limit: Math.min(MAX_PAGE, Math.max(1, args.limit ?? 20)), offset: Math.max(0, args.offset ?? 0) };
}

/** Rows fetched with one extra: the extra row says whether more exist and is dropped here. */
export function takePage<T>(rows: T[], limit: number, offset: number): { items: T[]; offset: number; limit: number; hasMore: boolean } {
  return { items: rows.slice(0, limit), offset, limit, hasMore: rows.length > limit };
}

/** Text cut to `max` characters. `truncated` says whether anything was cut. */
export function clip(value: string | null | undefined, max: number): { text: string; truncated: boolean } {
  const s = value ?? "";
  return s.length > max ? { text: s.slice(0, max), truncated: true } : { text: s, truncated: false };
}

/**
 * Copies the named text fields of `row` cut to their limits and lists the ones that were cut under
 * `truncated` (left out when none were).
 */
export function clipFields<K extends string>(row: Record<K, string | null | undefined>, limits: Record<K, number>): Record<K, string> & { truncated?: K[] } {
  const out = {} as Record<K, string>;
  const cut: K[] = [];
  for (const key of Object.keys(limits) as K[]) {
    const { text, truncated } = clip(row[key], limits[key]);
    out[key] = text;
    if (truncated) cut.push(key);
  }
  return cut.length ? { ...out, truncated: cut } : out;
}

/** An https link a person can open, or null (storage paths and keys never go out). */
export function openableUrl(url: string | null | undefined): string | null {
  return url && /^https:\/\//i.test(url) ? url : null;
}

/** A date for output: ISO text, or null. */
export const isoOrNull = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
