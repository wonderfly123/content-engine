import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { startVoiceUpload } from "@/lib/reels/cloud-accept";
import { StorageNotConfiguredError, StorageRequestError } from "@/lib/storage/r2";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  ref: z.string().uuid(),
  /** The recording's type as the browser made it (a `;codecs=...` part is dropped). */
  contentType: z.string().min(1).max(100),
  sizeBytes: z.number().int(),
});

/**
 * Where the browser puts a voice-over recorded on Review and edit, for a cut uploaded with its library clip list
 * (lib/reels/cloud-accept.ts startVoiceUpload). The recording goes straight to R2 with the returned link; Accept then
 * sends `voice=1` without it. The key is built on the server from the row; the browser never names one.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwned(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  try {
    const { ref, contentType, sizeBytes } = parsed.data;
    return NextResponse.json(await startVoiceUpload(access, ref, { contentType, sizeBytes }, access.user.userId));
  } catch (err) {
    if (err instanceof StorageNotConfiguredError) return NextResponse.json({ error: "File storage is not set up on this app yet." }, { status: 503 });
    if (err instanceof StorageRequestError) return NextResponse.json({ error: "File storage did not answer. Try again in a moment." }, { status: 502 });
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
