import { NextResponse, type NextRequest } from "next/server";
import { reportLimiter, reportSchema, sendUploadReport } from "@/lib/assets/upload-report";
import { guard, requireBrand } from "@/lib/auth/workspace";

export const runtime = "nodejs";

/**
 * POST /api/assets/uploads/report { brandId, files: [{ name, size, stage, message }] }: the upload panel reports a batch's
 * files that never became assets (refused type, storage upload failed, complete failed). One email for the whole batch.
 * 429 after 5 reports in 10 minutes per user. Answers { emailed } and never fails the page because email is not set up.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body = await req.json().catch(() => null);
  const access = await requireBrand((body as { brandId?: unknown } | null)?.brandId);
  const parsed = reportSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  if (!reportLimiter.allow(`${access.user.userId}`)) return NextResponse.json({ error: "rate_limited", message: "Too many reports; try again in a few minutes." }, { status: 429 });
  const result = await sendUploadReport(access.name, access.user.email ?? null, parsed.data.files);
  return NextResponse.json({ emailed: result.sent });
});
