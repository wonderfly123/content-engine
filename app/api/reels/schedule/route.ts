import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AccessError, guard, requireOwnedBrandAdmin } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { userTagsFor } from "@/lib/publishing/user-tags";
import { collaboratorsFor, REEL_MODES } from "@/lib/reels/placement";
import { unscheduleUploadedCut } from "@/lib/reels/schedule-cloud";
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
  /** Instagram usernames tagged in the post; checked below (up to 20, not for a Story). */
  userTags: z.array(z.string().max(60)).max(40).optional(),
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
  const tags = userTagsFor(mode === "story", parsed.data.userTags);
  if (!tags.ok) return NextResponse.json({ error: tags.problem }, { status: 400 });
  try {
    const done = await approveCut(access, ref, { caption, when: new Date(when), mode, coverAt, hook, collaborators: collabs.names, userTags: tags.names }, await readsLocalReels());
    return NextResponse.json(done);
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
