/**
 * "Deleted in the app, do not import again": the folder importer (scripts/import-library.ts) skips a file whose
 * path is listed here, so a permanent delete (lib/assets/purge.ts) sticks. Kept in the brand's settings_json as
 * `importSkipPaths` (no table of its own). Newest paths are last; the list holds at most IMPORT_SKIP_CAP paths and
 * the oldest are dropped past that.
 *
 * A second list, `importSkipHashes`, holds the MD5 of the contents (lib/assets/md5.ts) of every deleted file that had
 * one, so the same file is also recognised under another path, from a browser upload or from a later Drive import.
 * It has the same cap and the same writes. Hints only: nothing is blocked because of it (the upload asks first).
 *
 * Both writes are one SQL statement each (the merge, de-duplication and cap happen in the database), so two purges
 * at the same moment cannot lose each other's paths.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { FINISHED_PATH_PREFIX } from "@/lib/assets/finished";
import { isMd5 } from "@/lib/assets/md5";

export const IMPORT_SKIP_CAP = 20_000;
export const APP_UPLOAD_PATH_PREFIX = "app-upload/";

/** A source_path the folder importer made (not an app upload or a finished video filed from a cut). */
export const isFolderImportPath = (p: string | null | undefined): p is string =>
  !!p && !p.startsWith(APP_UPLOAD_PATH_PREFIX) && !p.startsWith(FINISHED_PATH_PREFIX);

const KEY = "importSkipPaths";
const HASH_KEY = "importSkipHashes";
type Key = typeof KEY | typeof HASH_KEY;
const existingOf = (key: Key) => sql`(case when jsonb_typeof(settings_json -> ${sql.raw(`'${key}'`)}) = 'array' then settings_json -> ${sql.raw(`'${key}'`)} else '[]'::jsonb end)`;

/** Adds the folder-import paths among `paths` to the brand's list. Returns how many were offered; never throws. */
export async function rememberDeletedImportPaths(brandId: string, paths: readonly string[]): Promise<number> {
  return remember(KEY, brandId, [...new Set(paths.filter(isFolderImportPath))]);
}

/** Adds the MD5s among `hashes` (any stored file, manual uploads included) to the brand's list. Returns how many were offered; never throws. */
export async function rememberDeletedImportHashes(brandId: string, hashes: readonly string[]): Promise<number> {
  return remember(HASH_KEY, brandId, [...new Set(hashes.filter(isMd5))]);
}

async function remember(key: Key, brandId: string, fresh: string[]): Promise<number> {
  if (fresh.length === 0) return 0;
  const existing = existingOf(key);
  try {
    await db.execute(sql`
      update brands set settings_json = jsonb_set(coalesce(settings_json, '{}'::jsonb), ${sql.raw(`'{${key}}'`)}, coalesce((
        select jsonb_agg(to_jsonb(m.p) order by m.o) from (
          select d.p, d.o from (
            select u.p, min(u.o) as o from (
              select e.p, e.o from jsonb_array_elements_text(${existing}) with ordinality as e(p, o)
              union all
              select n.p, n.o + 1000000000 from jsonb_array_elements_text(${JSON.stringify(fresh)}::jsonb) with ordinality as n(p, o)
            ) u group by u.p
          ) d order by d.o desc limit ${IMPORT_SKIP_CAP}
        ) m
      ), '[]'::jsonb))
      where id = ${brandId}`);
  } catch (err) {
    console.warn(`[purge] could not remember ${fresh.length} deleted import ${key === KEY ? "paths" : "fingerprints"}: ${(err as Error)?.name ?? "unknown"}`);
  }
  return fresh.length;
}

/** Takes `paths` off the brand's list (the importer brought them back on purpose). One statement. */
export async function forgetDeletedImportPaths(brandId: string, paths: readonly string[]): Promise<void> {
  return forget(KEY, brandId, paths);
}

/** Takes `hashes` off the brand's list (the file was brought back on purpose). One statement. */
export async function forgetDeletedImportHashes(brandId: string, hashes: readonly string[]): Promise<void> {
  return forget(HASH_KEY, brandId, hashes.map((h) => h.toLowerCase()));
}

async function forget(key: Key, brandId: string, items: readonly string[]): Promise<void> {
  const gone = [...new Set(items)];
  if (gone.length === 0) return;
  const existing = existingOf(key);
  await db.execute(sql`
    update brands set settings_json = jsonb_set(coalesce(settings_json, '{}'::jsonb), ${sql.raw(`'{${key}}'`)}, coalesce((
      select jsonb_agg(e.p order by e.o) from jsonb_array_elements_text(${existing}) with ordinality as e(p, o)
      where e.p <> all (select jsonb_array_elements_text(${JSON.stringify(gone)}::jsonb))
    ), '[]'::jsonb))
    where id = ${brandId}`);
}

async function read(key: Key, brandId: string): Promise<string[]> {
  const [row] = await db.select({ s: schema.brands.settingsJson }).from(schema.brands).where(eq(schema.brands.id, brandId)).limit(1);
  const list = (row?.s as Record<string, unknown> | null | undefined)?.[key];
  return Array.isArray(list) ? list.filter((p): p is string => typeof p === "string") : [];
}

/** The brand's list of paths, oldest first (read only). */
export const readDeletedImportPaths = (brandId: string): Promise<string[]> => read(KEY, brandId);

/** The brand's list of content fingerprints (MD5), oldest first (read only). */
export const readDeletedImportHashes = (brandId: string): Promise<string[]> => read(HASH_KEY, brandId);
