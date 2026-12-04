/**
 * Test helpers for cuts whose files are on "this machine": a temporary jobs folder (VIDEO_JOBS_DIR) and a
 * `reel_cuts` row with `cut.local` naming files in it. Used with the in-memory database from
 * app/api/__tests__/separation/world.ts.
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import type { Seeded, TestDb } from "@/app/api/__tests__/separation/world";
import * as schema from "@/lib/db/schema";
import type { LocalFiles, UploadedCut } from "@/lib/reels/stores/types";

/** Two clips: footage/one.mov 2..5 at 1x (3 s), ../../generic-build/two.mov 10..40 at 20x (1.5 s). */
export const EDL = "footage/one.mov|2|3|1\n../../generic-build/two.mov|10|40|20\n";

export interface LocalCutInput {
  job?: string;
  cutId?: string;
  cut?: Partial<UploadedCut>;
  local?: LocalFiles;
  /** Files to write, relative to the job's `_cuts` folder. */
  files?: Record<string, string>;
}

/** A fresh jobs folder; set as VIDEO_JOBS_DIR. Returns it and a function that puts the previous value back. */
export async function useJobsDir(prefix: string): Promise<{ dir: string; restore: () => Promise<void> }> {
  const previous = process.env.VIDEO_JOBS_DIR;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  process.env.VIDEO_JOBS_DIR = path.join(dir, "jobs");
  await fs.mkdir(process.env.VIDEO_JOBS_DIR, { recursive: true });
  return {
    dir: process.env.VIDEO_JOBS_DIR,
    restore: async () => {
      if (previous === undefined) delete process.env.VIDEO_JOBS_DIR;
      else process.env.VIDEO_JOBS_DIR = previous;
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

/** A row for a cut made on this machine, with its files written under the jobs folder. Returns the row id. */
export async function seedLocalCut(db: TestDb, s: Seeded, input: LocalCutInput = {}): Promise<string> {
  const job = input.job ?? "demo";
  const cutId = input.cutId ?? "a";
  const cuts = path.join(process.env.VIDEO_JOBS_DIR!, job, "_cuts");
  const files = { "previews/a.mp4": "preview-bytes", "edl/a.tsv": EDL, ...input.files };
  for (const [rel, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(cuts, rel)), { recursive: true });
    await fs.writeFile(path.join(cuts, rel), content);
  }
  const id = crypto.randomUUID();
  const key = `ws/${s.workspaceId}/reels/${id}/v1-${crypto.randomUUID()}.mp4`;
  const [media] = await db
    .insert(schema.mediaObjects)
    .values({ workspaceId: s.workspaceId, brandId: s.brandId, kind: "preview", r2Key: key, filename: `${cutId}-v1.mp4`, contentType: "video/mp4", sizeBytes: 13, status: "ready", uploadedBy: s.user.userId })
    .returning({ id: schema.mediaObjects.id });
  const cut: UploadedCut = {
    id: cutId,
    title: "A",
    seconds: 30,
    mode: "music",
    stage: "cut_review",
    preview: key,
    final: key,
    hook: "",
    hookBurned: "",
    mediaId: media.id,
    ...input.cut,
    local: input.local ?? { preview: "previews/a.mp4", final: "previews/a.mp4", edl: "edl/a.tsv" },
  };
  await db.insert(schema.reelCuts).values({ id, workspaceId: s.workspaceId, brandId: s.brandId, job, cutId, version: 1, status: "ready", uploadedBy: s.user.userId, cut });
  return id;
}

export async function rowById(db: TestDb, id: string): Promise<typeof schema.reelCuts.$inferSelect> {
  const [row] = await db.select().from(schema.reelCuts).where(eq(schema.reelCuts.id, id));
  return row;
}
