import type { NextRequest } from "next/server";
import { startLibraryUpload } from "@/lib/assets/library-upload";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { jsonBody } from "@/lib/media/http";

export const runtime = "nodejs";
export const maxDuration = 60;

/** POST /api/assets/uploads: opens an upload of one file into a brand's library on R2 (lib/assets/library-upload.ts). */
export const POST = guard(async (req: NextRequest) => {
  const body = await jsonBody(req);
  const access = await requireBrand((body as { brandId?: unknown } | null)?.brandId);
  return startLibraryUpload(body, { brandId: access.brandId, workspaceId: access.workspaceId, slug: access.slug });
});
