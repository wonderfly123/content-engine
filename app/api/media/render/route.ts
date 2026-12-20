/**
 * POST /api/media/render — the render container's callback (workers/render on Cloudflare), for its jobs:
 * `render` (a cut's clip edit, lib/reels/cloud-render.ts, or a video made for Download, lib/reels/cloud-download.ts), `proxy` (a library video's web copy,
 * lib/assets/web-copy.ts), `pictures` (a carousel's text burned into its slides, lib/reels/picture-render.ts) and
 * `prepare` (a picture the reviewer added made into a clean slide, lib/reels/slide-pictures-server.ts).
 *
 * Public path with no session: the container signs the raw body and `withRenderSignature` (lib/media/render-worker.ts)
 * refuses anything else with 403 before any database work. The body only names a job; storage keys come from the
 * rows. A job the app does not know (or no longer waits for) is acknowledged with 200 and ignored, so a replay or a
 * superseded job changes nothing.
 */
import { NextResponse } from "next/server";
import { applyProxyResult } from "@/lib/assets/web-copy";
import { withStorage } from "@/lib/media/http";
import { picturesCallbackSchema, prepareCallbackSchema, renderCallbackSchema, withRenderSignature } from "@/lib/media/render-worker";
import { startQueuedAcceptFor } from "@/lib/reels/cloud-accept-queue";
import { applyDownloadResult } from "@/lib/reels/cloud-download";
import { applyRenderResult } from "@/lib/reels/cloud-render";
import { applyPicturesResult } from "@/lib/reels/picture-render";
import { applyPrepareResult } from "@/lib/reels/slide-pictures-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withRenderSignature(async (_req, body) =>
  withStorage(async () => {
    if ((body as { kind?: unknown } | null)?.kind === "pictures") {
      const pictures = picturesCallbackSchema.safeParse(body);
      if (!pictures.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
      const { status, body: answer } = await applyPicturesResult(pictures.data);
      return NextResponse.json(answer, { status });
    }
    if ((body as { kind?: unknown } | null)?.kind === "prepare") {
      const prepared = prepareCallbackSchema.safeParse(body);
      if (!prepared.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
      const { status, body: answer } = await applyPrepareResult(prepared.data);
      return NextResponse.json(answer, { status });
    }
    const parsed = renderCallbackSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    if (parsed.data.kind === "render") {
      // A video made for Download (a side render): only that cut's download changes. Any other job goes on below.
      const download = await applyDownloadResult(parsed.data);
      if (download) return NextResponse.json(download.body, { status: download.status });
      const { status, body: answer, queued } = await applyRenderResult(parsed.data);
      // A clip edit landed with an Accept queued on it: its accept render starts now (failures are recorded on the cut).
      if (queued) await startQueuedAcceptFor(queued);
      return NextResponse.json(answer, { status });
    }
    const { status, body: answer } = await applyProxyResult(parsed.data);
    return NextResponse.json(answer, { status });
  }),
);
