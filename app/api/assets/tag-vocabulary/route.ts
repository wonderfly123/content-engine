import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { vocabularyFor } from "@/lib/assets/tag-vocabulary";
import { guard, requireBrand } from "@/lib/auth/workspace";

export const runtime = "nodejs";

/** GET /api/assets/tag-vocabulary?brandId= -> { groups: { product: [...], people: [...], ... }, terms: [...], meanings: { term: when-to-use } }: the brand's fixed tag list (config/tagging). */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  const parsed = z.object({ brandId: z.string().uuid() }).safeParse(Object.fromEntries(req.nextUrl.searchParams.entries()));
  if (!parsed.success) return NextResponse.json({ error: "invalid_query" }, { status: 400 });
  const access = await requireBrand(parsed.data.brandId);
  const v = vocabularyFor(access.slug);
  return NextResponse.json({ groups: v.groups, terms: v.terms, meanings: v.meanings });
});
