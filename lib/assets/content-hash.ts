/**
 * Looking files up by their contents (MD5, lib/assets/md5.ts) inside one brand. Hints only: the answer says "a file with the
 * same fingerprint is in the library" or "you deleted a file with this fingerprint before"; nothing is refused because of it,
 * and the fingerprint comes from the caller, so it is never trusted for anything that matters.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { readDeletedImportHashes } from "@/lib/assets/import-skip";
import { isMd5 } from "@/lib/assets/md5";
import { db, schema } from "@/lib/db";

const { assets, assetReplacedFiles } = schema;

export interface InLibrary {
  md5: string;
  assetId: string;
  title: string;
}

export interface HashCheck {
  /** Fingerprints that match a non-archived asset of the brand (one entry per fingerprint). */
  found: InLibrary[];
  /** Fingerprints of files the brand deleted for good earlier (and that are not in the library now). */
  deleted: string[];
}

/** The brand's non-archived assets whose content fingerprint is among `md5s`; other brands' assets are never looked at. */
export async function findAssetsByMd5(brandId: string, md5s: readonly string[]): Promise<InLibrary[]> {
  const wanted = [...new Set(md5s.filter(isMd5))];
  if (wanted.length === 0) return [];
  const rows = await db
    .select({ id: assets.id, label: assets.label, md5: assets.contentMd5 })
    .from(assets)
    .where(and(eq(assets.brandId, brandId), eq(assets.archived, false), isNotNull(assets.contentMd5), inArray(assets.contentMd5, wanted)))
    .orderBy(assets.createdAt);
  const out = new Map<string, InLibrary>();
  for (const r of rows) if (r.md5 && !out.has(r.md5)) out.set(r.md5, { md5: r.md5, assetId: r.id, title: r.label });
  // An original replaced by a smaller copy (asset_replaced_files) is in the library too: as that copy.
  const rest = wanted.filter((h) => !out.has(h));
  if (rest.length) {
    const replaced = await db
      .select({ id: assets.id, label: assets.label, md5: assetReplacedFiles.oldMd5 })
      .from(assetReplacedFiles)
      .innerJoin(assets, eq(assets.id, assetReplacedFiles.assetId))
      .where(and(eq(assetReplacedFiles.brandId, brandId), eq(assets.brandId, brandId), eq(assets.archived, false), inArray(assetReplacedFiles.oldMd5, rest)));
    for (const r of replaced) if (r.md5 && !out.has(r.md5)) out.set(r.md5, { md5: r.md5, assetId: r.id, title: r.label });
  }
  return [...out.values()];
}

/** For each valid fingerprint: is it in the library, or was it deleted before. */
export async function checkHashes(brandId: string, md5s: readonly string[]): Promise<HashCheck> {
  const wanted = [...new Set(md5s.filter(isMd5))];
  const found = await findAssetsByMd5(brandId, wanted);
  const inLibrary = new Set(found.map((f) => f.md5));
  const listed = new Set(wanted.some((h) => !inLibrary.has(h)) ? await readDeletedImportHashes(brandId) : []);
  return { found, deleted: wanted.filter((h) => !inLibrary.has(h) && listed.has(h)) };
}
