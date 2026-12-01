import { NextResponse, type NextRequest } from "next/server";
import { listEvents, listEventsQuerySchema } from "@/lib/assets/events";
import { guard, requireBrand } from "@/lib/auth/workspace";

export const runtime = "nodejs";

/**
 * GET /api/assets/events?brandId=
 *
 * The brand's events with their facts and how many (non-archived) assets each holds, newest month first:
 * { events: [{ id, name, eventDate, month, client, eventType, usageRights, notes, editedFields,
 *              createdAt, updatedAt, assetCount }] }
 */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  const parsed = listEventsQuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()));
  if (!parsed.success) return NextResponse.json({ error: "invalid_query", details: parsed.error.flatten() }, { status: 400 });
  const { brandId } = await requireBrand(parsed.data.brandId);
  return NextResponse.json({ events: await listEvents(brandId) });
});
