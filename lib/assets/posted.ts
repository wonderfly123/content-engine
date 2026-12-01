/**
 * Finished or Posted. Only those two are named; everything else is simply the library.
 *
 *   Posted    derived, never stored: the asset came from syncing a published Instagram post (source "imported_from_post").
 *   Finished  section "finished_edits", unless the asset is Posted (a Posted asset is never Finished, whatever its section).
 *
 * Pure (no database), so the browser can use it too. The SQL twins live in lib/assets/list.ts (postedSql, finishedSql).
 */
export const POSTED_SOURCE = "imported_from_post";
export const FINISHED_SECTION_VALUE = "finished_edits";

type Kinded = { source?: string | null; section?: string | null };

export const isPostedAsset = (a: Kinded): boolean => a.source === POSTED_SOURCE;
export const isFinishedAsset = (a: Kinded): boolean => !isPostedAsset(a) && a.section === FINISHED_SECTION_VALUE;

/** Whether a bulk or single "Finished video: yes/no" change may touch this asset: never a Posted asset, a logo or a graphic. */
export const canChangeSection = (a: Kinded & { kind?: string | null }): boolean => !isPostedAsset(a) && a.kind !== "logo" && a.kind !== "graphic";
