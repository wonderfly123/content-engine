import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { writeThumb } from "@/lib/reels/render";
import { resolveInCuts, resolveInJob } from "@/lib/reels/store";
import { clipAssets } from "@/lib/reels/cloud-assets";
import { assetIdsOf, hasCloudClips } from "@/lib/reels/cloud-clips";
import { MEDIA_LINK_SECONDS, getUploadedRow, type ReelCutRow } from "@/lib/reels/stores/cloud";
import { presignGet, R2_URI_PREFIX, StorageNotConfiguredError } from "@/lib/storage/r2";
import { capabilityOf, readsLocalReels } from "@/lib/reels/stores/local-files";
import { NEEDS_LOCAL } from "@/lib/reels/stores/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * For a cut with cloud clips: the library thumbnail of an asset the cut uses (`file` = its asset id), one still per
 * asset (no per-time frames). A redirect to a short link for a thumbnail on our bucket, or to the stored link.
 */
async function cloudThumb(row: ReelCutRow, assetId: string): Promise<Response> {
  const id = assetId.toLowerCase();
  if (!assetIdsOf(row.cut).includes(id)) return new Response("not found", { status: 404 });
  const asset = (await clipAssets({ workspaceId: row.workspaceId, brandId: row.brandId }, [id])).get(id);
  const stored = asset?.thumbnailUrl ?? "";
  let url: string | null = null;
  if (stored.startsWith(R2_URI_PREFIX)) {
    const key = stored.slice(R2_URI_PREFIX.length);
    if (key.startsWith(`ws/${row.workspaceId.toLowerCase()}/`) && !key.split("/").includes("..")) {
      try {
        url = presignGet(key, MEDIA_LINK_SECONDS);
      } catch (err) {
        if (err instanceof StorageNotConfiguredError) return new Response("file storage is not set up", { status: 503 });
        throw err;
      }
    }
  } else if (stored.startsWith("https://")) url = stored;
  if (!url) return new Response("not found", { status: 404 });
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "private, max-age=300" } });
}

/**
 * One small frame of a clip's source file, for the blocks on the clip editor's timeline. Cached in the job's
 * _cuts/.thumbs. Needs the cut's local files on this server; otherwise a plain refusal. A cut with cloud clips gets its
 * assets' library thumbnails instead (cloudThumb).
 */
export const GET = guard(async (req: NextRequest): Promise<Response> => {
  const ref = req.nextUrl.searchParams.get("ref");
  const access = await requireOwned(schema.reelCuts, ref);
  const row = await getUploadedRow(access, ref as string);
  if (row && hasCloudClips(row.cut)) return cloudThumb(row, req.nextUrl.searchParams.get("file") ?? "");
  if (!row || !(await capabilityOf(row, await readsLocalReels())).local) return new Response(NEEDS_LOCAL.thumb, { status: 400 });
  const file = req.nextUrl.searchParams.get("file") ?? "";
  const at = Number(req.nextUrl.searchParams.get("t") ?? "0");
  if (!/\.(mov|mp4|m4v)$/i.test(file) || !Number.isFinite(at) || at < 0) return new Response("bad request", { status: 400 });
  try {
    const source = resolveInJob(row.job, file);
    const stat = await fs.stat(source);
    const name = createHash("sha1").update(`${file}:${stat.mtimeMs}`).digest("hex").slice(0, 16);
    const out = resolveInCuts(row.job, `.thumbs/${name}-${Math.round(at * 10)}.jpg`);
    await writeThumb(source, at, out);
    return new Response(new Uint8Array(await fs.readFile(out)), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400" } });
  } catch {
    return new Response("not found", { status: 404 });
  }
});
