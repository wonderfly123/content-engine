import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { guard, requireBrandBySlug, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { CAPTION_MAX_CHARS, MAX_CAPTION_LINES } from "@/lib/reels/captions";
import { MAX_CLIP_NOTES, MAX_CLIP_NOTE_TEXT } from "@/lib/reels/clip-notes";
import { REEL_MODES } from "@/lib/reels/placement";
import { planInputSchema } from "@/lib/reels/plan";
import { listUploadedCuts } from "@/lib/reels/stores/cloud";
import { readsLocalReels } from "@/lib/reels/stores/local-files";
import { deleteCut, patchCut } from "@/lib/reels/stores/review";
import { MAX_SPOKEN_CHARS } from "@/lib/reels/voice-script";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The brand's cuts in review, one per cut: every member who reaches the brand gets them. What each cut offers
 * on this server (its local files, its clip list) is only there for a person with the local_reels flag on a machine that has
 * the files.
 */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  const access = await requireBrandBySlug(req.nextUrl.searchParams.get("brand") ?? "");
  return NextResponse.json({ cuts: await listUploadedCuts(access, await readsLocalReels()) });
});

/** Every request names the cut by its row id; `requireOwned` checks the caller against the row's brand. */
const refOf = (body: unknown): unknown => (body as { ref?: unknown } | null)?.ref;

const patchSchema = z.object({
  ref: z.string().uuid(),
  action: z.enum(["request_changes", "remove_note", "save_caption", "save_choices", "save_hook", "save_voice_script", "save_captions", "set_plan", "save_cover_photo", "save_cover"]),
  // One waiting note to take back: its place in the list, and its text so a list that changed meanwhile is not cut wrongly.
  remove: z.object({ kind: z.enum(["overall", "clip"]), index: z.number().int().min(0), text: z.string().min(1) }).optional(),
  note: z.string().max(2000).optional(),
  // Notes on specific clips: the clip's position in the cut (from 1) and the section it covers, in seconds into the cut.
  clipNotes: z.array(z.object({ clip: z.number().int().min(1), from: z.number().min(0), to: z.number().min(0), text: z.string().min(1).max(MAX_CLIP_NOTE_TEXT) })).max(MAX_CLIP_NOTES).optional(),
  caption: z.string().max(2200).optional(),
  // Final review choices saved without scheduling: where it goes and the cover frame (with `caption`). `coverAt` alone: save_cover.
  mode: z.enum(REEL_MODES).optional(),
  coverAt: z.number().min(0).finite().nullable().optional(),
  // Instagram usernames to invite as collaborators (save_choices); checked in patchCut.
  collaborators: z.array(z.string().max(60)).max(20).optional(),
  // Instagram usernames tagged in the post (save_choices); checked in patchCut (up to 20).
  userTags: z.array(z.string().max(60)).max(40).optional(),
  // Opening text saved without accepting (save_hook, or with save_choices).
  hook: z.string().max(120).optional(),
  voiceScript: z.string().max(MAX_SPOKEN_CHARS).optional(),
  // The reviewer's captions: on or off, one style (a colour by name; y, size and the box width are clamped), and the words of each stored line in order.
  captions: z
    .object({
      on: z.boolean(),
      style: z.object({ y: z.number().finite(), size: z.number().finite(), color: z.string().max(32), width: z.number().finite().optional() }).strict(),
      texts: z.array(z.string().max(CAPTION_MAX_CHARS)).max(MAX_CAPTION_LINES),
    })
    .strict()
    .optional(),
  // A library photo as the cover (save_cover_photo): its asset id, or null for the frame cover again. Checked in patchCut.
  coverAssetId: z.string().uuid().nullable().optional(),
  // The posting plan (set_plan): date, time, where it goes, collaborators, people tagged; null clears it.
  plan: planInputSchema.nullable().optional(),
});

export const PATCH = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwned(schema.reelCuts, refOf(body));
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  try {
    return NextResponse.json({ cut: await patchCut(access, parsed.data.ref, parsed.data, await readsLocalReels()) });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});

/** Deletes a cut from the first review. The row is marked deleted; no file is removed. */
export const DELETE = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwned(schema.reelCuts, refOf(body));
  try {
    await deleteCut(access, refOf(body) as string);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
