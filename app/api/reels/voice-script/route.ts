import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireOwned } from "@/lib/auth/workspace";
import { getCredentialForBrand } from "@/lib/credentials/store";
import { schema } from "@/lib/db";
import { sampleFrames } from "@/lib/reels/render";
import { getUploadedRow, updateUploadedCut } from "@/lib/reels/stores/cloud";
import { capabilityOf, localFile, readsLocalReels } from "@/lib/reels/stores/local-files";
import { NEEDS_LOCAL, inFirstReview } from "@/lib/reels/stores/review";
import { readScriptSources, writeVoiceScript } from "@/lib/reels/voice-script-writer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ ref: z.string().uuid(), force: z.boolean().optional() });

/** Scripts being written right now, so a cut asked for twice at once is still written once. */
const writing = new Map<string, Promise<string>>();

/**
 * Writes a ready-to-speak voice-over script for a cut in review, from the job's story notes, the reviewer's
 * earlier voice-overs, the editor's draft and stills from the cut, and saves it with the cut. A cut that
 * already has one gets that one back; only `force` (Regenerate script) writes it again. Needs the cut's local
 * files on this server.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwned(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { ref, force } = parsed.data;
  const admin = await readsLocalReels();
  const row = await getUploadedRow(access, ref);
  if (!row) return NextResponse.json({ error: "cut not found" }, { status: 400 });
  if (!(await capabilityOf(row, admin)).local) return NextResponse.json({ error: NEEDS_LOCAL.voice }, { status: 400 });
  const cut = row.cut;
  if (!inFirstReview(cut.stage)) return NextResponse.json({ error: "this cut is not waiting for review" }, { status: 400 });

  if (cut.voiceScript?.trim() && !force) return NextResponse.json({ script: cut.voiceScript, saved: true });

  const key = await getCredentialForBrand(access.brandId, "anthropic");
  if (!key) return NextResponse.json({ error: "Claude is not connected for this organization (Settings > Integrations)." }, { status: 400 });

  try {
    // Stills are a help, not a requirement: a cut whose file cannot be read still gets a script from the text.
    let pending = force ? undefined : writing.get(ref);
    if (!pending) {
      pending = (async () => {
        const frames = Promise.resolve().then(() => sampleFrames(localFile(row.job, cut.local, "preview"))).catch(() => []);
        const [sources, stills] = await Promise.all([readScriptSources(row.job), frames]);
        const script = await writeVoiceScript(cut, { ...sources, frames: stills }, key);
        await updateUploadedCut(access, ref, (c) => { c.voiceScript = script; }, admin);
        return script;
      })();
      writing.set(ref, pending);
      void pending.catch(() => undefined).finally(() => { if (writing.get(ref) === pending) writing.delete(ref); });
    }
    return NextResponse.json({ script: await pending });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 502 });
  }
});
