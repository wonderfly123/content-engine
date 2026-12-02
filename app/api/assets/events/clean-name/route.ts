import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { cleanEventName } from "@/lib/assets/clean-name";
import { RateLimiter } from "@/lib/assets/rate-limit";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { getCredential } from "@/lib/credentials/store";

export const runtime = "nodejs";

const bodySchema = z.object({ brandId: z.string().uuid(), name: z.string().trim().min(1).max(160) });
/** 30 checks per user per 10 minutes (per server instance). */
const limiter = new RateLimiter(30, 10 * 60_000);

/**
 * POST /api/assets/events/clean-name { brandId, name } -> { name, client, eventType, changed, reason, source }
 * One small Haiku call with the workspace's own key (lib/assets/clean-name.ts). It only suggests; without a key, or if
 * the call fails, the answer is the local tidy (source "local"). Never blocks an upload.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body = await req.json().catch(() => null);
  const access = await requireBrand((body as { brandId?: unknown } | null)?.brandId);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  if (!limiter.allow(access.user.userId)) return NextResponse.json({ error: "rate_limited", message: "Too many name checks; try again in a few minutes." }, { status: 429 });
  const key = await getCredential(access.workspaceId, "anthropic").catch(() => null);
  const { cleaned } = await cleanEventName(key, parsed.data.name, access.name);
  return NextResponse.json(cleaned);
});
