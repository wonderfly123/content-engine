import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { generateVoiceover } from "@/lib/reels/ai-voice";
import { getUploadedRow } from "@/lib/reels/stores/cloud";
import { capabilityOf, readsLocalReels } from "@/lib/reels/stores/local-files";
import { NEEDS_LOCAL, inFirstReview } from "@/lib/reels/stores/review";
import { MAX_SPOKEN_CHARS, spokenTextProblem } from "@/lib/reels/voice-script";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 900;

const bodySchema = z.object({
  ref: z.string().uuid(),
  /** What the voice should say, as the reviewer left it. */
  text: z.string().max(MAX_SPOKEN_CHARS * 2),
});

/**
 * Speaks a cut's voice-over script with the AI voice and returns the audio (WAV). Nothing is saved here: the
 * reviewer listens, then the take is sent on accept exactly like a recorded one. Like every voice-over action,
 * it needs the cut's local files on this server.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwned(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const row = await getUploadedRow(access, parsed.data.ref);
  if (!row) return NextResponse.json({ error: "cut not found" }, { status: 400 });
  if (!(await capabilityOf(row, await readsLocalReels())).local) return NextResponse.json({ error: NEEDS_LOCAL.voice }, { status: 400 });
  if (!inFirstReview(row.cut.stage)) return NextResponse.json({ error: "this cut is not waiting for review" }, { status: 400 });
  const text = parsed.data.text.trim();
  const problem = spokenTextProblem(text);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });

  try {
    const wav = await generateVoiceover(text);
    return new NextResponse(new Uint8Array(wav), { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 502 });
  }
});
