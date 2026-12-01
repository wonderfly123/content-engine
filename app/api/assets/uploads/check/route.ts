import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { checkHashes } from "@/lib/assets/content-hash";
import { MD5_PATTERN } from "@/lib/assets/md5";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { jsonBody } from "@/lib/media/http";

export const runtime = "nodejs";
export const maxDuration = 30;

const MAX_HASHES = 200;

const bodySchema = z.object({
  brandId: z.string().uuid(),
  md5s: z.array(z.string().regex(MD5_PATTERN)).min(1).max(MAX_HASHES),
});

/**
 * POST /api/assets/uploads/check { brandId, md5s: [1..200] }: which of these file fingerprints are already in the brand's
 * library ({ md5, assetId, title }) and which belong to files the brand deleted for good before. Only this brand's assets are
 * ever looked at. A hint for the upload page, nothing is refused because of it (lib/assets/md5.ts).
 */
export const POST = guard(async (req: NextRequest) => {
  const body = await jsonBody(req);
  const access = await requireBrand((body as { brandId?: unknown } | null)?.brandId);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid", message: `Send the brand and 1 to ${MAX_HASHES} file fingerprints.` }, { status: 400 });
  return NextResponse.json(await checkHashes(access.brandId, parsed.data.md5s));
});
