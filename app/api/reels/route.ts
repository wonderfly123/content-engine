import { promises as fs } from "node:fs";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AccessError, guard, requireBrandBySlug, requireLocalReels, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { MAX_CLIP_NOTES, MAX_CLIP_NOTE_TEXT, addClipNotes, addOverallNote, overallNotes, pinClipNotes, type ClipNote } from "@/lib/reels/clip-notes";
import { parseEdl } from "@/lib/reels/clips";
import { deleteCut, listCuts, readManifest, resolveInCuts, updateCut } from "@/lib/reels/store";
import { asDiskView, type ReelCutView } from "@/lib/reels/stores";
import { listUploadedCuts } from "@/lib/reels/stores/cloud";
import { deleteUploadedCut, patchUploadedCut } from "@/lib/reels/stores/cloud-review";
import { MAX_SPOKEN_CHARS } from "@/lib/reels/voice-script";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** True for the platform admin (who may read the jobs on this machine's disk), false for anyone else signed in. */
async function readsLocalReels(): Promise<boolean> {
  try {
    await requireLocalReels();
    return true;
  } catch (err) {
    if (err instanceof AccessError && err.status === 404) return false;
    throw err;
  }
}

/**
 * The brand's cuts in review. Uploaded cuts go to any member who reaches the brand; the jobs on this
 * machine's disk are added only for the platform admin. Without `brand`, only the admin's disk jobs (as before).
 */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  const brand = req.nextUrl.searchParams.get("brand") ?? undefined;
  if (!brand) {
    await requireLocalReels();
    return NextResponse.json({ cuts: (await listCuts()).map(asDiskView) });
  }
  const access = await requireBrandBySlug(brand);
  const uploaded = await listUploadedCuts(access);
  const disk = (await readsLocalReels()) ? (await listCuts(brand)).map(asDiskView) : [];
  const cuts: ReelCutView[] = [...disk, ...uploaded];
  return NextResponse.json({ cuts });
});

/** An uploaded cut is named by its row id; the rest of the request is checked by each route as for a disk cut. */
const refOf = (body: unknown): string | null => {
  const ref = (body as { ref?: unknown } | null)?.ref;
  return typeof ref === "string" ? ref : null;
};

const uploadedPatchSchema = z.object({
  ref: z.string().uuid(),
  action: z.enum(["request_changes", "remove_note", "save_caption", "save_voice_script"]),
  remove: z.object({ kind: z.enum(["overall", "clip"]), index: z.number().int().min(0), text: z.string().min(1) }).optional(),
  note: z.string().max(2000).optional(),
  clipNotes: z.array(z.unknown()).max(MAX_CLIP_NOTES).optional(),
  caption: z.string().max(2200).optional(),
  voiceScript: z.string().max(MAX_SPOKEN_CHARS).optional(),
});

const patchSchema = z.object({
  job: z.string().min(1),
  id: z.string().min(1),
  action: z.enum(["request_changes", "remove_note", "save_caption", "save_voice_script"]),
  // One waiting note to take back: its place in the list, and its text so a list that changed meanwhile is not cut wrongly.
  remove: z.object({ kind: z.enum(["overall", "clip"]), index: z.number().int().min(0), text: z.string().min(1) }).optional(),
  note: z.string().max(2000).optional(),
  // Notes on specific clips: the clip's position in the cut (from 1) and the section it covers, in seconds into the cut.
  clipNotes: z.array(z.object({ clip: z.number().int().min(1), from: z.number().min(0), to: z.number().min(0), text: z.string().min(1).max(MAX_CLIP_NOTE_TEXT) })).max(MAX_CLIP_NOTES).optional(),
  caption: z.string().max(2200).optional(),
  voiceScript: z.string().max(MAX_SPOKEN_CHARS).optional(),
});

export const PATCH = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  if (refOf(body) !== null) {
    const access = await requireOwned(schema.reelCuts, refOf(body));
    const uploaded = uploadedPatchSchema.safeParse(body);
    if (!uploaded.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
    try {
      return NextResponse.json({ cut: await patchUploadedCut(access, uploaded.data.ref, uploaded.data) });
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 400 });
    }
  }
  await requireLocalReels();
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { job, id, action, note, caption, voiceScript, clipNotes, remove } = parsed.data;
  try {
    // Clip notes are pinned to the cut's current clip list, so the editor gets the source file and timecodes of each.
    let pinned: ClipNote[] = [];
    if (action === "request_changes" && clipNotes?.length) {
      const edl = (await readManifest(job))?.cuts.find((c) => c.id === id)?.edl;
      if (!edl) throw new Error("this cut has no clip list to pin notes to");
      pinned = pinClipNotes(parseEdl(await fs.readFile(resolveInCuts(job, edl), "utf8")), clipNotes);
    }
    const cut = await updateCut(job, id, (c) => {
      if (action === "request_changes") {
        if (!note?.trim() && pinned.length === 0) throw new Error("say what should change");
        // A cut already waiting on changes keeps what was asked for: this send-back adds to the list.
        const waiting = Boolean(c.changesRequested);
        c.note = addOverallNote(waiting ? c.note : "", note);
        const clips = addClipNotes(waiting ? c.clipNotes ?? [] : [], pinned);
        if (clips.length) c.clipNotes = clips; else delete c.clipNotes;
        c.changesRequested = true;
        if (c.stage === "final_review") c.stage = "editing";
      } else if (action === "remove_note") {
        if (!remove) throw new Error("say which note to remove");
        if (c.stage !== "cut_review" && c.stage !== "voiceover") throw new Error("this cut is with the editor");
        const changed = new Error("the notes changed; reload and try again");
        if (remove.kind === "overall") {
          const lines = overallNotes(c.note);
          if (lines[remove.index] !== remove.text) throw changed;
          lines.splice(remove.index, 1);
          c.note = lines.join("\n");
        } else {
          const clips = [...(c.clipNotes ?? [])];
          if (clips[remove.index]?.text !== remove.text) throw changed;
          clips.splice(remove.index, 1);
          if (clips.length) c.clipNotes = clips; else delete c.clipNotes;
        }
        // Nothing left to change: the cut is no longer waiting on the editor.
        if (!c.note && !c.clipNotes?.length) c.changesRequested = false;
      } else if (action === "save_caption") {
        c.caption = (caption ?? "").trim();
      } else if (action === "save_voice_script") {
        if (c.stage !== "cut_review" && c.stage !== "voiceover") throw new Error("this cut is not waiting for review");
        c.voiceScript = voiceScript ?? "";
      }
    });
    return NextResponse.json({ cut });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});

const deleteSchema = z.object({ job: z.string().min(1), id: z.string().min(1) });

/** Deletes a cut from the first review. The cut moves to the manifest's `deleted` list; no file is removed. */
export const DELETE = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  if (refOf(body) !== null) {
    const access = await requireOwned(schema.reelCuts, refOf(body));
    try {
      await deleteUploadedCut(access, refOf(body)!);
      return NextResponse.json({ ok: true });
    } catch (err) {
      return NextResponse.json({ error: (err as Error).message }, { status: 400 });
    }
  }
  await requireLocalReels();
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  try {
    await deleteCut(parsed.data.job, parsed.data.id, ["cut_review", "voiceover"]);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
