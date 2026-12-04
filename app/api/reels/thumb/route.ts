import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import type { NextRequest } from "next/server";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { writeThumb } from "@/lib/reels/render";
import { resolveInCuts, resolveInJob } from "@/lib/reels/store";
import { getUploadedRow } from "@/lib/reels/stores/cloud";
import { capabilityOf, readsLocalReels } from "@/lib/reels/stores/local-files";
import { NEEDS_LOCAL } from "@/lib/reels/stores/review";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One small frame of a clip's source file, for the blocks on the clip editor's timeline. Cached in the job's
 * _cuts/.thumbs. Needs the cut's local files on this server; otherwise a plain refusal.
 */
export const GET = guard(async (req: NextRequest): Promise<Response> => {
  const ref = req.nextUrl.searchParams.get("ref");
  const access = await requireOwned(schema.reelCuts, ref);
  const row = await getUploadedRow(access, ref as string);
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
