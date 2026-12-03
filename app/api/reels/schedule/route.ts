import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AccessError, guard, requireBrandBySlug, requireLocalReels, requireOwned } from "@/lib/auth/workspace";
import { schema } from "@/lib/db";
import { REEL_MODES, scheduleCut } from "@/lib/reels/schedule";
import { scheduleUploadedCut, unscheduleUploadedCut } from "@/lib/reels/schedule-cloud";
import { readManifest, resolveInCuts, updateCut } from "@/lib/reels/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const bodySchema = z.object({
  job: z.string().min(1),
  id: z.string().min(1),
  caption: z.string().min(1).max(2200),
  when: z.string().datetime(),
  mode: z.enum(REEL_MODES),
  coverAt: z.number().min(0).max(3600),
  /** Opening on-screen text the reviewer picked or wrote; empty or missing means none. */
  hook: z.string().max(120).optional(),
});

const uploadedSchema = bodySchema.omit({ job: true, id: true }).extend({ ref: z.string().uuid() });

/** Final approval of an uploaded cut (`ref`): straight from R2, no files on this machine (lib/reels/schedule-cloud.ts). */
async function scheduleUploaded(body: unknown): Promise<NextResponse> {
  const access = await requireOwned(schema.reelCuts, (body as { ref?: unknown }).ref);
  const parsed = uploadedSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { ref, caption, when, mode, coverAt, hook } = parsed.data;
  try {
    return NextResponse.json({ cut: await scheduleUploadedCut(access, ref, { caption, when: new Date(when), mode, coverAt, hook }) });
  } catch (err) {
    if (err instanceof AccessError) throw err;
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
}

const hasRef = (body: unknown): boolean => typeof (body as { ref?: unknown } | null)?.ref === "string";

/** Final approval: hosts the finished file and queues it on the calendar. */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  if (hasRef(body)) return scheduleUploaded(body);
  await requireLocalReels();
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { job, id, caption, when, mode, coverAt } = parsed.data;
  const hook = (parsed.data.hook ?? "").trim();
  try {
    const manifest = await readManifest(job);
    const cut = manifest?.cuts.find((c) => c.id === id);
    if (!manifest || !cut) throw new Error("cut not found");
    const { workspaceId } = await requireBrandBySlug(manifest.brand);
    if (cut.stage !== "final_review" || !cut.final) throw new Error("this cut is not ready for final approval");
    if (hook !== (cut.hookBurned ?? "")) {
      // The approved text is not on the video yet. Keep the approval; the editor changes the text and schedules with these details.
      if (new Date(when).getTime() < Date.now() + 60_000) throw new Error("the scheduled time is in the past");
      const pending = await updateCut(job, id, (c) => {
        c.hook = hook;
        c.caption = caption.trim();
        c.approval = { when, mode, coverAt };
        c.coverAt = coverAt;
        c.note = `Approved for ${new Date(when).toLocaleString()}. ${hook ? `Add opening text: "${hook}"` : "Remove the opening text"}, then schedule it.`;
        c.changesRequested = true;
        c.stage = "editing";
      });
      return NextResponse.json({ cut: pending, pendingText: true });
    }
    const done = await scheduleCut({
      brandSlug: manifest.brand,
      workspaceId,
      video: resolveInCuts(job, cut.final),
      caption,
      when: new Date(when),
      mode,
      coverAt,
      title: `${job} · ${cut.title}`,
      job,
      cutId: id,
    });
    const updated = await updateCut(job, id, (c) => {
      c.stage = "scheduled";
      c.caption = caption.trim();
      c.scheduledFor = done.when.toISOString();
      c.postId = done.postId;
      c.coverAt = coverAt;
      c.trial = mode === "normal" ? null : mode === "trial-auto" ? "auto" : "manual";
    });
    return NextResponse.json({ cut: updated });
  } catch (err) {
    if (err instanceof AccessError) throw err;
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});

const unscheduleSchema = z.object({ ref: z.string().uuid() });

/**
 * Unschedule an uploaded cut: its post leaves the calendar (only before it starts publishing) and the cut goes back
 * to Final review, so a new version can be uploaded. There is no disk counterpart; only `ref` is accepted.
 */
export const DELETE = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body: unknown = await req.json().catch(() => null);
  const access = await requireOwned(schema.reelCuts, (body as { ref?: unknown } | null)?.ref);
  const parsed = unscheduleSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  try {
    return NextResponse.json({ cut: await unscheduleUploadedCut(access, parsed.data.ref) });
  } catch (err) {
    if (err instanceof AccessError) throw err;
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
});
