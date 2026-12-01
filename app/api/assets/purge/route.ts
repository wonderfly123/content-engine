import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { purgeAssets } from "@/lib/assets/purge";
import { guard, requireBrandOwner } from "@/lib/auth/workspace";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_PURGE = 200;

const bodySchema = z.object({
  brandId: z.string().uuid(),
  assetIds: z.array(z.string().uuid()).min(1).max(MAX_PURGE),
  confirm: z.literal(true),
});

/**
 * POST /api/assets/purge { brandId, assetIds: [1..200], confirm: true }: deletes the assets for good, files and rows.
 * Assets that are used in a post or plan are kept. Answers { deleted, skipped, failed } (lib/assets/purge.ts).
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  // Deleting files for good is the workspace owner's (403 for staff); staff can archive.
  const { brandId, workspaceId } = await requireBrandOwner(parsed.data.brandId);
  const result = await purgeAssets({ brandId, workspaceId, assetIds: parsed.data.assetIds });
  return NextResponse.json(result);
});
