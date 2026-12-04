import { promises as fs } from "node:fs";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { clipsProblem, formatEdl, parseEdl, totalSeconds, MAX_CLIPS, type Clip } from "@/lib/reels/clips";
import { hasCloudClips } from "@/lib/reels/cloud-clips";
import { editorClips, revertCloudClips, saveCloudClips } from "@/lib/reels/cloud-render";
import { renderClips, sourceDuration } from "@/lib/reels/render";
import { jobDir, resolveInCuts, resolveInJob } from "@/lib/reels/store";
import { getUploadedCut, getUploadedRow, updateUploadedCut, type ReelCutRow } from "@/lib/reels/stores/cloud";
import { pushLocalFile } from "@/lib/reels/stores/cloud-file";
import { capabilityOf, localFile, readsLocalReels } from "@/lib/reels/stores/local-files";
import { NEEDS_LOCAL, inFirstReview } from "@/lib/reels/stores/review";
import { StorageNotConfiguredError, StorageRequestError } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 600;

const VIDEO = /\.(mov|mp4|m4v)$/i;

/** Length of each source file named by the clips; files that are missing or not video are left out. */
async function sourceLengths(job: string, clips: Clip[]): Promise<Map<string, number>> {
  const lengths = new Map<string, number>();
  await Promise.all([...new Set(clips.map((c) => c.file))].map(async (file) => {
    if (!VIDEO.test(file)) return;
    try {
      lengths.set(file, await sourceDuration(resolveInJob(job, file)));
    } catch {
      // unknown footage: reported by clipsProblem
    }
  }));
  return lengths;
}

/**
 * The row, once the caller is checked against its brand and the cut has a clip list here: its cloud clips (library
 * assets, any member who reaches the brand) or its local clip list on this server (platform admin).
 */
async function withClips(ref: unknown): Promise<{ access: Awaited<ReturnType<typeof requireOwned>>; row: ReelCutRow; admin: boolean; cloud: boolean } | NextResponse> {
  const access = await requireOwned(schema.reelCuts, ref);
  const admin = await readsLocalReels();
  const row = await getUploadedRow(access, ref as string);
  if (!row) return NextResponse.json({ error: "cut not found" }, { status: 400 });
  if (hasCloudClips(row.cut)) return { access, row, admin, cloud: true };
  if (!(await capabilityOf(row, admin)).clips) return NextResponse.json({ error: NEEDS_LOCAL.clips }, { status: 400 });
  return { access, row, admin, cloud: false };
}

/** A storage or worker failure as a plain sentence. */
function cloudError(err: unknown): NextResponse {
  if (err instanceof StorageNotConfiguredError) return NextResponse.json({ error: "File storage is not set up on this app yet." }, { status: 503 });
  if (err instanceof StorageRequestError) return NextResponse.json({ error: "File storage did not answer. Try again in a moment." }, { status: 502 });
  return NextResponse.json({ error: (err as Error).message }, { status: 400 });
}

/**
 * The cut's clips, each with the length of its source file so the editor knows how far an edge can be dragged. For a
 * cut with cloud clips: `file` is the library asset's id, each clip has its `label`, and `footage` lists the library
 * videos the cut uses with whether their web copies can be played yet (missing ones are asked for here).
 */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  const found = await withClips(req.nextUrl.searchParams.get("ref"));
  if (found instanceof NextResponse) return found;
  const { row } = found;
  if (found.cloud) {
    try {
      return NextResponse.json(await editorClips(row, req.nextUrl.origin));
    } catch (err) {
      return cloudError(err);
    }
  }
  try {
    const clips = parseEdl(await fs.readFile(localFile(row.job, row.cut.local, "edl"), "utf8"));
    const lengths = await sourceLengths(row.job, clips);
    const missing = clips.find((c) => !lengths.has(c.file));
    if (missing) throw new Error(`footage not found: ${missing.file}`);
    return NextResponse.json({ clips: clips.map((c) => ({ ...c, max: lengths.get(c.file) })) });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});

const clipSchema = z.object({
  file: z.string().min(1).max(300),
  in: z.number().min(0),
  dur: z.number().positive(),
  speed: z.number().positive(),
  cropX: z.number().min(0).max(1).optional(),
});
/** A cloud cut's clip: `file` is a library asset id; `sound` is carried through from the stored list. */
const cloudClipSchema = clipSchema.extend({ file: z.string().uuid(), sound: z.boolean().optional() });
const cloudBodySchema = z.union([
  z.object({ ref: z.string().uuid(), clips: z.array(cloudClipSchema).min(1).max(MAX_CLIPS) }),
  z.object({ ref: z.string().uuid(), revert: z.literal(true) }),
]);

const bodySchema = z.union([
  z.object({ ref: z.string().uuid(), clips: z.array(clipSchema).min(1).max(200) }),
  z.object({ ref: z.string().uuid(), revert: z.literal(true) }),
]);

/**
 * Saves the reviewer's clip edit: writes a new clip list, re-renders the preview from it, and points the cut at
 * both. The editor's own version is kept in `local.original`; `revert` goes back to it. Either way the new preview
 * is uploaded to R2 as the cut's cloud copy (lib/reels/stores/cloud-file.ts); the review state is not reset.
 *
 * A cut with cloud clips is rendered in the cloud instead (lib/reels/cloud-render.ts): the answer comes at once with
 * the cut `rendering`, and the new video replaces the old one when the render container calls back.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const found = await withClips((body as { ref?: unknown } | null)?.ref);
  if (found instanceof NextResponse) return found;
  const { access, row, admin } = found;
  if (found.cloud) {
    const parsed = cloudBodySchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
    try {
      const cut = "revert" in parsed.data
        ? await revertCloudClips(access, parsed.data.ref, admin)
        : await saveCloudClips(access, parsed.data.ref, parsed.data.clips, access.user.userId, admin, req.nextUrl.origin);
      return NextResponse.json({ cut });
    } catch (err) {
      return cloudError(err);
    }
  }
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { ref } = parsed.data;
  const job = row.job;
  const local = row.cut.local!;
  try {
    if (!inFirstReview(row.cut.stage)) throw new Error("this cut is not waiting for review");
    let seconds: number | undefined;
    if ("revert" in parsed.data) {
      const original = local.original;
      if (!original) throw new Error("this cut has not been edited");
      await updateUploadedCut(access, ref, (c) => {
        if (c.local?.original?.preview !== original.preview) throw new Error("the clips changed; reload and try again");
        const { original: _o, ...rest } = c.local ?? {};
        c.local = { ...rest, edl: original.edl, preview: original.preview };
        c.cloudStale = { ...c.cloudStale, preview: true, at: new Date().toISOString(), error: "upload not finished" };
      }, admin);
    } else {
      const clips: Clip[] = parsed.data.clips;
      const lengths = await sourceLengths(job, clips);
      const problem = clipsProblem(clips, (file) => lengths.get(file));
      if (problem) throw new Error(problem);

      const safeId = row.cutId.replace(/[^a-zA-Z0-9._-]/g, "-");
      const dir = resolveInCuts(job, "previews/app");
      await fs.mkdir(dir, { recursive: true });
      await fs.mkdir(resolveInCuts(job, "edl/app"), { recursive: true });
      const n = (await fs.readdir(dir)).filter((f) => f.startsWith(`${safeId}-edit`) && f.endsWith(".mp4")).length + 1;
      const edl = `edl/app/${safeId}-edit${n}.tsv`;
      const preview = `previews/app/${safeId}-edit${n}.mp4`;
      await fs.writeFile(resolveInCuts(job, edl), formatEdl(clips));
      await renderClips(jobDir(job), clips, resolveInCuts(job, preview), localFile(job, local, "preview"));

      await updateUploadedCut(access, ref, (c) => {
        if (c.local?.edl !== local.edl || c.local?.preview !== local.preview) throw new Error("the clips changed; reload and try again");
        c.local = { ...c.local, original: c.local?.original ?? { edl: local.edl!, preview: local.preview! }, edl, preview };
        // Any trim was made against the old preview.
        delete c.edits;
        // Until the upload below lands, the cloud copy is behind.
        c.cloudStale = { ...c.cloudStale, preview: true, at: new Date().toISOString(), error: "upload not finished" };
      }, admin);
      seconds = totalSeconds(clips);
    }
    const uploaded = await pushLocalFile(access, ref, "preview");
    const cut = await getUploadedCut(access, ref, admin);
    return NextResponse.json({ cut, ...(seconds !== undefined ? { seconds } : {}), cloud: uploaded.ok ? "uploaded" : `not uploaded: ${uploaded.error}` });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
