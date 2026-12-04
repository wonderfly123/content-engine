/**
 * POST /api/media/render — the render container's callback (workers/render on Cloudflare), for both of its jobs:
 * `render` (a cut's clip edit, lib/reels/cloud-render.ts) and `proxy` (a library video's web copy,
 * lib/assets/web-copy.ts).
 *
 * Public path with no session: the container signs the raw body and `withRenderSignature` (lib/media/render-worker.ts)
 * refuses anything else with 403 before any database work. The body only names a job; storage keys come from the
 * rows. A job the app does not know (or no longer waits for) is acknowledged with 200 and ignored, so a replay or a
 * superseded job changes nothing.
 */
import { NextResponse } from "next/server";
import { applyProxyResult } from "@/lib/assets/web-copy";
import { withStorage } from "@/lib/media/http";
import { renderCallbackSchema, withRenderSignature } from "@/lib/media/render-worker";
import { applyRenderResult } from "@/lib/reels/cloud-render";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = withRenderSignature(async (_req, body) =>
  withStorage(async () => {
    const parsed = renderCallbackSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "invalid" }, { status: 400 });
    const { status, body: answer } = parsed.data.kind === "render" ? await applyRenderResult(parsed.data) : await applyProxyResult(parsed.data);
    return NextResponse.json(answer, { status });
  }),
);
