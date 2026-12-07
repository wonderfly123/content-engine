import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { isValidKeep } from "@/lib/reels/edits";
import { isTextColor } from "@/lib/reels/text-style";
import { readsLocalReels } from "@/lib/reels/stores/local-files";
import { acceptCut } from "@/lib/reels/stores/review";
import { StorageNotConfiguredError, StorageRequestError } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const EXT: Record<string, string> = { "audio/webm": "webm", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/wav": "wav" };
const MAX_BYTES = 50 * 1024 * 1024;

const second = z.number().min(0).max(3600);
const keepSchema = z.array(z.object({ from: second, to: second })).min(1).max(50);
const fieldsSchema = z.object({
  ref: z.string().uuid(),
  /** "1" = a voice-over (attached as `audio` for a cut with local files; already on R2 for a cloud cut), "0" = none. */
  voice: z.enum(["0", "1"]),
  /** Opening on-screen text; empty means none. */
  hook: z.string().max(120),
  /** Opening text timing and position (optional; clamped later): seconds on screen, centre x and y as a percent of the frame. */
  hookSeconds: z.coerce.number().finite().optional(),
  hookX: z.coerce.number().finite().optional(),
  hookY: z.coerce.number().finite().optional(),
  /** Opening text size (percent of the frame width; clamped later) and colour by palette name (cloud cuts; checked later). */
  hookSize: z.coerce.number().finite().optional(),
  hookColor: z.string().max(32).optional(),
  /** Opening text box width (percent of the frame width, the longest line; clamped later). Optional: a page from before it sends none. */
  hookWidth: z.coerce.number().finite().optional(),
});

/**
 * Accepts a cut from the review-and-edit step in one go: the reviewer's light edits, their voice-over (or the
 * choice to have none), and the opening text. The rules are in lib/reels/stores/review.ts. A cut with local files
 * sends its recording here as `audio`; a cut uploaded with its clip list sent it to R2 first (POST /api/reels/voice)
 * and sends no audio, and its accept may start a cloud render.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const form = await req.formData().catch(() => null);
  const text = (name: string) => { const v = form?.get(name); return typeof v === "string" ? v : ""; };
  const num = (name: string) => (text(name).trim() === "" ? undefined : text(name));
  const access = await requireOwned(schema.reelCuts, text("ref"));
  const fields = fieldsSchema.safeParse({
    ref: text("ref"), voice: text("voice"),
    // A form sends a line break as \r\n: kept as \n, the only control character the opening text may hold.
    hook: text("hook").replace(/\r\n?/g, "\n").trim(), hookSeconds: num("hookSeconds"), hookX: num("hookX"), hookY: num("hookY"),
    hookSize: num("hookSize"), hookColor: num("hookColor"), hookWidth: num("hookWidth"),
  });
  if (!fields.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { ref, hook, hookSeconds, hookX, hookY, hookSize, hookColor, hookWidth } = fields.data;
  const voice = fields.data.voice === "1";

  // Edits are only sent when the reviewer changed something.
  let keep: z.infer<typeof keepSchema> | null = null;
  if (text("edits")) {
    let raw: unknown = null;
    try { raw = JSON.parse(text("edits")); } catch { /* rejected below */ }
    const parsed = keepSchema.safeParse(raw);
    if (!parsed.success || !isValidKeep(parsed.data)) return NextResponse.json({ error: "invalid edits" }, { status: 400 });
    keep = parsed.data;
  }

  const audio = form?.get("audio");
  let recording: { bytes: Uint8Array; ext: string } | null = null;
  // Only a cut with local files sends the recording here; whether one was needed is decided in acceptCut.
  if (voice && audio !== null && audio !== undefined) {
    if (!(audio instanceof Blob) || audio.size === 0) return NextResponse.json({ error: "no recording received" }, { status: 400 });
    if (audio.size > MAX_BYTES) return NextResponse.json({ error: "recording is too large" }, { status: 413 });
    const ext = EXT[audio.type.split(";")[0]] ?? "";
    if (!ext) return NextResponse.json({ error: `unsupported recording type ${audio.type}` }, { status: 415 });
    recording = { bytes: new Uint8Array(await audio.arrayBuffer()), ext };
  }

  const placement = hookSeconds === undefined || hookX === undefined || hookY === undefined ? null : { seconds: hookSeconds, x: hookX, y: hookY };
  // Only a palette name: a colour the palette does not have is refused, never passed on.
  if (hookColor !== undefined && !isTextColor(hookColor)) return NextResponse.json({ error: "Pick one of the colours shown." }, { status: 400 });
  const style = hookSize === undefined || hookColor === undefined ? null : { size: hookSize, color: hookColor, ...(hookWidth === undefined ? {} : { width: hookWidth }) };
  try {
    const cut = await acceptCut(access, ref, { keep, voice, hook, placement, style, audio: recording }, await readsLocalReels(), { by: access.user.userId, origin: req.nextUrl.origin });
    return NextResponse.json({ cut });
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return NextResponse.json({ error: "File storage is not set up on this app yet." }, { status: 503 });
    if (err instanceof StorageRequestError) return NextResponse.json({ error: "File storage did not answer. Try again in a moment." }, { status: 502 });
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
