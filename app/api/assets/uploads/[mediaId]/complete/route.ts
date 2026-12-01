import type { NextRequest } from "next/server";
import { brandOfToken, completeLibraryUpload } from "@/lib/assets/library-upload";
import { guard, requireBrand } from "@/lib/auth/workspace";

export const runtime = "nodejs";
export const maxDuration = 60;

interface Ctx {
  params: Promise<{ mediaId: string }>;
}

/** POST /api/assets/uploads/[mediaId]/complete: the caller must reach the brand the signed id names (lib/assets/library-upload.ts). */
export const POST = guard(async (req: NextRequest, ctx: Ctx) => {
  const { mediaId } = await ctx.params;
  const access = await requireBrand(brandOfToken(mediaId));
  return completeLibraryUpload(req, mediaId, access);
});
