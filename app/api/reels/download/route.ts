import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { downloadLink, prepareDownload } from "@/lib/reels/cloud-download";
import { isTextColor } from "@/lib/reels/text-style";
import { readsLocalReels } from "@/lib/reels/stores/local-files";
import { StorageNotConfiguredError, StorageRequestError } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const num = z.number().finite();
const bodySchema = z.object({
  ref: z.string().uuid(),
  /** A voice-over: the recording was sent to R2 first (POST /api/reels/voice), as for Accept. */
  voice: z.boolean(),
  /** The opening text on the page; empty means none. Line breaks are kept as \n. */
  hook: z.string().max(120),
  /** Seconds on screen and the centre in percent of the frame (clamped later), as Accept sends them. */
  placement: z.object({ seconds: num, x: num, y: num }).nullable(),
  /** Size and box width in percent (clamped later) and the colour by palette name (checked here). */
  style: z.object({ size: num, color: z.string().max(32), width: num.optional() }).nullable(),
  /** A press of Download (may start a render), or the page checking on one (never starts anything). */
  start: z.boolean(),
});

/**
 * POST /api/reels/download: a video cut's Download on Review and edit. Answers `file` (download the cut's own video:
 * it already is what the player shows), `ready` with a fingerprint (GET below), `rendering`, or `failed` with a plain
 * sentence. The rules are in lib/reels/cloud-download.ts; nothing on the cut changes but its own download.
 *
 * GET /api/reels/download?ref=&fp=: a redirect to a short link to the ready download made from those settings, saved
 * under the cut's name. 404 when there is none. Storage keys never come from or go to the browser.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const raw = (await req.json().catch(() => null)) as { ref?: unknown } | null;
  const access = await requireOwned(schema.reelCuts, typeof raw?.ref === "string" ? raw.ref : null);
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { ref, voice, placement, style, start } = parsed.data;
  // Only a palette name: a colour the palette does not have is refused, never passed on.
  if (style && !isTextColor(style.color)) return NextResponse.json({ error: "Pick one of the colours shown." }, { status: 400 });
  const hook = parsed.data.hook.replace(/\r\n?/g, "\n").trim();
  try {
    const answer = await prepareDownload(access, ref, { voice, hook, placement, style, start }, await readsLocalReels(), { by: access.user.userId, origin: req.nextUrl.origin });
    return NextResponse.json(answer);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return NextResponse.json({ error: "File storage is not set up on this app yet." }, { status: 503 });
    if (err instanceof StorageRequestError) return NextResponse.json({ error: "File storage did not answer. Try again in a moment." }, { status: 502 });
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});

export const GET = guard(async (req: NextRequest): Promise<Response> => {
  const ref = req.nextUrl.searchParams.get("ref");
  const access = await requireOwned(schema.reelCuts, ref);
  const fp = req.nextUrl.searchParams.get("fp") ?? "";
  if (!/^[0-9a-f]{32}$/.test(fp)) return new Response("bad request", { status: 400 });
  let url: string | null;
  try {
    url = await downloadLink(access, ref as string, fp);
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return new Response("file storage is not set up", { status: 503 });
    throw err;
  }
  if (!url) return new Response("not found", { status: 404 });
  return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } });
});
