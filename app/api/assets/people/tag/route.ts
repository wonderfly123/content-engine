import { NextResponse, type NextRequest } from "next/server";
import { bulkTagSchema, tagAssets, untagAssets } from "@/lib/assets/people";
import { guard, requireBrand } from "@/lib/auth/workspace";

export const runtime = "nodejs";

/**
 * POST /api/assets/people/tag { brandId, personId, assetIds (1 to 500), action: "add" | "remove" }
 *
 * Puts one person on many assets of the brand (or takes them off): { done, skipped }. Ids that are not assets of the
 * brand are skipped, never tagged. 404 when the person is not one of the brand's (nothing is written).
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const parsed = bulkTagSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  const { brandId, user } = await requireBrand(parsed.data.brandId);
  const { personId, assetIds, action } = parsed.data;
  const result = action === "remove" ? await untagAssets(brandId, personId, assetIds) : await tagAssets(brandId, personId, assetIds, user.userId);
  if (!result) return NextResponse.json({ error: "Not found." }, { status: 404 });
  return NextResponse.json(result);
});
