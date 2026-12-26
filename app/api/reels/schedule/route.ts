import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AccessError, guard, requireOwnedBrandAdmin } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { tiktokOptionsSchema } from "@/lib/publishing/tiktok-options";
import { checkUserTags } from "@/lib/publishing/user-tags";
import { collaboratorsFor, REEL_MODES } from "@/lib/reels/placement";
import { unscheduleUploadedCut } from "@/lib/reels/schedule-cloud";
import { editScheduledCut, HOOK_IN_VIDEO } from "@/lib/reels/schedule-edit";
import { approveCut } from "@/lib/reels/schedule-row";
import { readsLocalReels } from "@/lib/reels/stores/local-files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const bodySchema = z.object({
  ref: z.string().uuid(),
  /** Required for everything except a Story (a Story has no caption: approveCut refuses an empty one otherwise). */
  caption: z.string().max(2200),
  when: z.string().datetime(),
  /** Where it goes and the cover frame are required for a video (a Story needs no cover; approveCut refuses without them). A picture piece needs neither: a photo Story may send mode "story", and a mode its shape does not allow is refused. */
  mode: z.enum(REEL_MODES).optional(),
  coverAt: z.number().min(0).max(3600).optional(),
  /** Opening on-screen text the reviewer picked or wrote; empty or missing means none. */
  hook: z.string().max(120).optional(),
  /** Instagram usernames to invite as collaborators; checked below (up to 3, not for a Story). */
  collaborators: z.array(z.string().max(60)).max(20).optional(),
  /** Instagram usernames tagged in the post (mentioned, on a Story); checked below (up to 20). */
  userTags: z.array(z.string().max(60)).max(40).optional(),
  /** Post to TikTok instead of Instagram, with these choices. Left out: Instagram, as before. */
  tiktok: tiktokOptionsSchema.optional(),
});

/**
 * Final approval (a brand admin's, 403 for editors): puts the finished video on the calendar, from the local file when the cut's files are on this
 * server, otherwise from the cloud file (lib/reels/schedule-row.ts).
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwnedBrandAdmin(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { ref, caption, when, mode, coverAt, hook } = parsed.data;
  const collabs = collaboratorsFor(mode, parsed.data.collaborators);
  if (!collabs.ok) return NextResponse.json({ error: collabs.problem }, { status: 400 });
  const tags = checkUserTags(parsed.data.userTags);
  if (!tags.ok) return NextResponse.json({ error: tags.problem }, { status: 400 });
  try {
    const done = await approveCut(access, ref, { caption, when: new Date(when), mode, coverAt, hook, collaborators: collabs.names, userTags: tags.names, tiktok: parsed.data.tiktok }, await readsLocalReels());
    return NextResponse.json(done);
  } catch (err) {
    if (err instanceof AccessError) throw err;
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});

/** The fields of a scheduled cut that can change; the ones left out stay as they are. Anything else is refused. */
const editSchema = z.strictObject({
  ref: z.string().uuid(),
  caption: bodySchema.shape.caption.optional(),
  when: bodySchema.shape.when.optional(),
  mode: bodySchema.shape.mode,
  coverAt: bodySchema.shape.coverAt,
  collaborators: bodySchema.shape.collaborators,
  userTags: bodySchema.shape.userTags,
});

/** Changes a cut that is already on the calendar, without taking its post off it (lib/reels/schedule-edit.ts). */
export const PATCH = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwnedBrandAdmin(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  if ((body as { hook?: unknown }).hook !== undefined) return NextResponse.json({ error: HOOK_IN_VIDEO }, { status: 400 });
  const parsed = editSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { ref, when, ...change } = parsed.data;
  try {
    return NextResponse.json({ cut: await editScheduledCut(access, ref, { ...change, ...(when ? { when: new Date(when) } : {}) }, await readsLocalReels()) });
  } catch (err) {
    if (err instanceof AccessError) throw err;
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});

const unscheduleSchema = z.object({ ref: z.string().uuid() });

/**
 * Unschedule a cut: its post leaves the calendar (only before it starts publishing) and the cut goes back to
 * Final review, so a new version can be made.
 */
export const DELETE = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwnedBrandAdmin(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  const parsed = unscheduleSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  try {
    return NextResponse.json({ cut: await unscheduleUploadedCut(access, parsed.data.ref) });
  } catch (err) {
    if (err instanceof AccessError) throw err;
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
