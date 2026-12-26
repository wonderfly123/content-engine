/**
 * Instagram Reel review pipeline: the shape of a cut, and the owner's local job folders.
 *
 * Review state lives in `reel_cuts` rows (lib/reels/stores). On the owner's machine each job keeps
 * <jobs>/<job>/_cuts/review.json as a WORKING COPY for the editing sessions, kept in step with the rows by
 * scripts/reel-sync.ts (pull before reading, push after writing). This file has the paths and the manifest's
 * read and write; nothing in the app reads review.json for review state.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ClipNote } from "./clip-notes";
import type { ReelEdits } from "./edits";

export const REEL_STAGES = ["cut_review", "voiceover", "editing", "final_review", "scheduled", "posted"] as const;
export type ReelStage = (typeof REEL_STAGES)[number];

export interface ReelCut {
  id: string;
  title: string;
  seconds: number;
  /** music = no voice-over. voice = has a recorded voice-over (and so gets captions). The editor's suggestion until the reviewer chooses in cut review. */
  mode: "music" | "voice";
  stage: ReelStage;
  /** In review.json: a path relative to the job's _cuts folder. On a row (lib/reels/stores/types.ts): an R2 key. */
  preview: string;
  /** The clip list (EDL) the preview was rendered from. With it, the reviewer can edit individual clips in the app. */
  edl?: string;
  /** Set once the reviewer edits clips in the app: `edl` and `preview` are then theirs, and this is what the editor made. */
  original?: { edl: string; preview: string };
  final?: string;
  voiceover?: string;
  /** Draft voice-over script shown while recording. */
  script?: string;
  /** The ready-to-speak script for the AI voice: written once, then only changed by the reviewer (their edits, or Regenerate script). */
  voiceScript?: string;
  /** Post caption (the text under the Reel). */
  caption?: string;
  /** Reviewer's note back to the editor. */
  note?: string;
  /** Reviewer's notes on specific clips, sent back with (or instead of) `note`. Each names the shot and footage it is about. */
  clipNotes?: ClipNote[];
  changesRequested?: boolean;
  /** Light edits from cut review (trim, sections cut out), for the editor to apply. The voice-over is timed to the edited cut. */
  edits?: ReelEdits;
  trial?: "manual" | "auto" | null;
  /** Where an approved Reel goes besides the default (Reels and grid): the Reels tab only, or a Story. Unset = Reels and grid. */
  placement?: "reels-only" | "story" | null;
  /** Instagram usernames invited as collaborators on the post (up to 3, no `@`). Not for a Story.
   * Unset = never chosen (Final review suggests some); [] = the reviewer chose none; a list = their choice. */
  collaborators?: string[];
  /** Instagram usernames tagged in the post ("Tag people", "Mention people" on a Story; up to 20, no `@`). Unset or [] = nobody. */
  userTags?: string[];
  /** Cover (thumbnail) frame, in seconds into the final video. Suggested by the editor, confirmed by the reviewer. */
  coverAt?: number;
  /** When the reviewer saved or confirmed `coverAt` as the cover (ISO time). Absent = the editor's suggestion. */
  coverConfirmedAt?: string;
  /** Final review choices saved without scheduling: ready to schedule. ISO time of the save; cleared on schedule or send back. */
  choicesSavedAt?: string;
  /** Opening on-screen text: drafts from the editor, the reviewer's pick (made in cut review, changeable in final review), and what is currently in the final file. */
  hookOptions?: string[];
  hook?: string;
  hookBurned?: string;
  /** How long the opening text shows from the start (seconds) and where its centre sits (percent of the frame). Unset means 3 s at 50/20. */
  hookSeconds?: number;
  hookPos?: { x: number; y: number };
  /** Set when the reviewer approved with opening text that is not on the video yet: the editor adds the text, then schedules with exactly these details. */
  approval?: { when: string; mode: "trial-manual" | "trial-auto" | "normal" | "reels-only" | "story"; coverAt?: number; collaborators?: string[]; userTags?: string[] };
  /** Where the post goes when it is not Instagram. Set while the cut is scheduled or posted; unset = Instagram. */
  platform?: "tiktok";
  scheduledFor?: string;
  postId?: string;
  updatedAt?: string;
}

export interface ReelManifest {
  job: string;
  /** Brand slug this job posts under. */
  brand: string;
  cuts: ReelCut[];
  /** Cuts taken out of review. Kept (and their files left on disk) so a delete can be undone. */
  deleted?: ReelCut[];
}

export function jobsDir(): string {
  return process.env.VIDEO_JOBS_DIR ?? path.join(os.homedir(), "Desktop", "ai-video-editing", "jobs");
}

const SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export function cutsDir(job: string): string {
  if (!SAFE_NAME.test(job)) throw new Error("invalid job name");
  return path.join(jobsDir(), job, "_cuts");
}

/** The job's footage folder; clip lists name their source files relative to it. */
export function jobDir(job: string): string {
  if (!SAFE_NAME.test(job)) throw new Error("invalid job name");
  return path.join(jobsDir(), job);
}

/**
 * Resolve a clip's source file. Paths are relative to the job folder, and a cut may borrow footage from another job
 * (`../turf/footage/x.mov`) or a shared folder beside the jobs (`../../generic-build/x.mov`), so anything inside the
 * video library (the folder that holds `jobs`) is allowed. Anything outside it, or in a `.trash`, is refused.
 */
export function resolveInJob(job: string, relative: string): string {
  const library = path.dirname(jobsDir());
  const full = path.resolve(jobDir(job), relative);
  if (!full.startsWith(library + path.sep)) throw new Error("path escapes the video library");
  if (path.relative(library, full).split(path.sep).some((part) => part === ".trash")) throw new Error("path is in the trash");
  return full;
}

/** Resolve a manifest-relative path, refusing anything that escapes the job's _cuts folder. */
export function resolveInCuts(job: string, relative: string): string {
  const root = cutsDir(job);
  const full = path.resolve(root, relative);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error("path escapes the job folder");
  return full;
}

/** The working copy the editing sessions read and write, and the snapshot of what the last pull wrote. */
export const MANIFEST_FILE = "review.json";
export const BASE_FILE = "review.base.json";

export function manifestPath(job: string, name: string = MANIFEST_FILE): string {
  return path.join(cutsDir(job), name);
}

/** A JSON file, or null when it is missing or unreadable. */
export async function readJsonFile<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Writes JSON atomically: a temporary file next to it, then a rename. */
export async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await fs.writeFile(file + ".tmp", JSON.stringify(value, null, 2) + "\n");
  await fs.rename(file + ".tmp", file);
}

export const readManifest = (job: string, name: string = MANIFEST_FILE): Promise<ReelManifest | null> => readJsonFile<ReelManifest>(manifestPath(job, name));

/** The job folders on this machine (safe names only). */
export async function listJobs(): Promise<string[]> {
  try {
    return (await fs.readdir(jobsDir(), { withFileTypes: true })).filter((d) => d.isDirectory() && SAFE_NAME.test(d.name)).map((d) => d.name);
  } catch {
    return [];
  }
}
