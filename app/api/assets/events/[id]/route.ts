import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { EventNameTakenError, deleteEvent, updateEvent, updateEventSchema, viewEvent } from "@/lib/assets/events";
import { guard, requireBrand, requireOwned } from "@/lib/auth/workspace";
import { assetEvents } from "@/lib/db/schema";
import { embedEventLater } from "@/lib/assets/embed";
import { saveHandles } from "@/lib/assets/instagram-accounts";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * PATCH /api/assets/events/[id]
 *
 * A person edits an event: name, eventDate (YYYY-MM-DD), month (YYYY-MM), client, eventType, usageRights, notes,
 * instagramHandles (usernames in order, the client's first; cleaned and checked here)
 * (null clears one). Renaming or changing the month applies to every asset of the event (they read it from the
 * event, and their leading tags are rewritten). Edited fields are remembered so the importer never overwrites them.
 * 409 when another event of the brand already has that name.
 */
export const PATCH = guard(async (req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const json = await req.json().catch(() => null);
  const parsed = updateEventSchema.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  if (Object.keys(parsed.data).length === 0) return NextResponse.json({ error: "no_fields" }, { status: 400 });
  const { brandId } = await requireOwned(assetEvents, id);
  try {
    const row = await updateEvent(id, brandId, parsed.data);
    if (!row) return NextResponse.json({ error: "not_found" }, { status: 404 });
    // The event's accounts become searchable in "Collab with" for this brand (an account already saved is left as it is).
    if (parsed.data.instagramHandles?.length) await saveHandles(brandId, parsed.data.instagramHandles, "event");
    // The event's name, client, type and notes are part of each of its assets' search text.
    if (parsed.data.name !== undefined || parsed.data.client !== undefined || parsed.data.eventType !== undefined || parsed.data.notes !== undefined) embedEventLater(id);
    return NextResponse.json({ event: viewEvent(row) });
  } catch (err) {
    if (err instanceof EventNameTakenError) return NextResponse.json({ error: "name_taken", message: err.message }, { status: 409 });
    throw err;
  }
});

const deleteQuerySchema = z.object({ brandId: z.string().uuid() });

/**
 * DELETE /api/assets/events/[id]?brandId=
 *
 * Deletes the event, never its assets: they stay in the library with no event and lose the event's name and month tags
 * (their other tags stay). { deleted: true, assetsDetached }. 404 when the brand is not the caller's or the event is not the brand's.
 */
export const DELETE = guard(async (req: NextRequest, ctx: RouteContext): Promise<NextResponse> => {
  const { id } = await ctx.params;
  const parsed = deleteQuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()));
  if (!parsed.success) return NextResponse.json({ error: "invalid_query", details: parsed.error.flatten() }, { status: 400 });
  const { brandId } = await requireBrand(parsed.data.brandId);
  const result = await deleteEvent(id, brandId);
  if (!result) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return NextResponse.json({ deleted: true, assetsDetached: result.assetsDetached });
});
