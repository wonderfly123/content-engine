/**
 * The pure part of scripts/load-plan.ts: reads a posting-plan file (`{ rows: [{ date, time, id, title, place, season,
 * tags, note }] }`) and turns each row into the plan stored on its cut. `id` is the cut's `reel_cuts` row id (`ref`).
 *
 *   place  G grid Reel or picture -> normal, C carousel -> normal, R Reels tab only -> reels-only, T trial -> trial-manual
 *   tags   Instagram usernames -> collaborators (checked like Final review's: up to 3, none on a trial)
 */
import { z } from "zod";
import { checkPlan, PLAN_SEASONS, type CutPlan } from "./plan";
import type { ReelMode } from "./placement";
import type { PieceKind } from "./stores/types";

export const PLACE_MODES: Record<string, ReelMode> = { G: "normal", C: "normal", R: "reels-only", T: "trial-manual" };

const rowSchema = z.object({
  date: z.string(),
  time: z.string(),
  id: z.string(),
  title: z.string().optional(),
  place: z.string(),
  season: z.string().optional(),
  tags: z.array(z.string()).optional(),
  note: z.string().optional(),
});
export type PlanFileRow = z.infer<typeof rowSchema>;
const fileSchema = z.object({ rows: z.array(rowSchema) });

/** The rows of a plan file, or throws a plain sentence naming what is wrong. Other top-level keys (hold, skip) are ignored. */
export function parsePlanFile(json: unknown): PlanFileRow[] {
  const parsed = fileSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`The plan file is not { rows: [...] }: ${issue ? `${issue.path.join(".")} ${issue.message}` : "unreadable"}`);
  }
  return parsed.data.rows;
}

/**
 * The plan for one row and the cut it names (its kind decides whether it is a picture piece), or the problem. A
 * carousel letter on a video, or a video letter on a picture piece, is reported rather than guessed.
 */
export function planFromRow(row: PlanFileRow, kind: PieceKind | undefined): { ok: true; plan: CutPlan } | { ok: false; problem: string } {
  const mode = PLACE_MODES[row.place.trim().toUpperCase()];
  if (!mode) return { ok: false, problem: `place "${row.place}" is not G, C, R or T` };
  const picture = kind === "carousel" || kind === "image";
  if (row.place.trim().toUpperCase() === "C" && !picture) return { ok: false, problem: "place C (carousel) but the cut is a video" };
  const season = (PLAN_SEASONS as readonly string[]).includes(row.season ?? "") ? (row.season as CutPlan["season"]) : undefined;
  if (row.season && !season) return { ok: false, problem: `season "${row.season}" is not ${PLAN_SEASONS.join(", ")}` };
  return checkPlan({ date: row.date, time: row.time, mode, collaborators: row.tags ?? [], ...(season ? { season } : {}), ...(row.note?.trim() ? { note: row.note } : {}) }, picture);
}
