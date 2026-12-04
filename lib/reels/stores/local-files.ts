/**
 * Whether a cut "has local files" on this server, and the paths of those files.
 *
 * A cut has local files here when all three hold:
 *   1. the caller passes `requireLocalReels()` (platform admin),
 *   2. the row's `cut.local` is set (only the owner's own tools set it: scripts/migrate-local-review.ts,
 *      scripts/reel-sync.ts; a connector upload never does),
 *   3. the job folder `<VIDEO_JOBS_DIR>/<job>/_cuts` exists on this machine.
 * It has a clip list here when, on top of that, `local.edl` names a file that exists.
 *
 * Paths are always resolved through `resolveInCuts`, which refuses anything that escapes the job folder.
 */
import { promises as fs } from "node:fs";
import { AccessError, requireLocalReels } from "@/lib/auth/workspace";
import { cutsDir, resolveInCuts } from "@/lib/reels/store";
import type { LocalFiles, UploadedCut } from "./types";

export interface Capability {
  /** Local files are on this server and the caller may use them. */
  local: boolean;
  /** The clip list is on this server too. */
  clips: boolean;
}

export const NO_LOCAL: Capability = { local: false, clips: false };

/** True for the platform admin (who may use the files on this machine), false for anyone else signed in. */
export async function readsLocalReels(): Promise<boolean> {
  try {
    await requireLocalReels();
    return true;
  } catch (err) {
    if (err instanceof AccessError && err.status === 404) return false;
    throw err;
  }
}

async function isDir(full: string): Promise<boolean> {
  return (await fs.stat(full).catch(() => null))?.isDirectory() ?? false;
}

async function isFile(full: string): Promise<boolean> {
  return (await fs.stat(full).catch(() => null))?.isFile() ?? false;
}

/** The job folder exists on this machine. Invalid job names read as absent. `seen` caches per job within one listing. */
export async function jobFolderHere(job: string, seen?: Map<string, Promise<boolean>>): Promise<boolean> {
  const cached = seen?.get(job);
  if (cached) return cached;
  let dir: string;
  try {
    dir = cutsDir(job);
  } catch {
    return false;
  }
  const check = isDir(dir);
  seen?.set(job, check);
  return check;
}

/** What this cut offers on this server for this caller. `admin` is `readsLocalReels()` for the request. */
export async function capabilityOf(row: { job: string; cut: Pick<UploadedCut, "local"> }, admin: boolean, seen?: Map<string, Promise<boolean>>): Promise<Capability> {
  const local = row.cut.local;
  if (!admin || !local || !(await jobFolderHere(row.job, seen))) return NO_LOCAL;
  let clips = false;
  if (local.edl) {
    try {
      clips = await isFile(resolveInCuts(row.job, local.edl));
    } catch {
      clips = false;
    }
  }
  return { local: true, clips };
}

/** The absolute path of one of the cut's local files; throws a plain sentence when it is not set. */
export function localFile(job: string, local: LocalFiles | undefined, which: "preview" | "final" | "edl" | "voiceover"): string {
  const relative = local?.[which];
  if (!relative) throw new Error(which === "edl" ? "this cut has no clip list" : `this cut has no local ${which} file`);
  return resolveInCuts(job, relative);
}

/** A local file's size and modification time, or null when it is not there. */
export async function stampOf(full: string): Promise<{ size: number; mtimeMs: number } | null> {
  const s = await fs.stat(full).catch(() => null);
  return s?.isFile() ? { size: s.size, mtimeMs: Math.round(s.mtimeMs) } : null;
}
