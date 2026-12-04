import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { cleanEventName } from "@/lib/assets/clean-name";
import { RateLimiter } from "@/lib/assets/rate-limit";
import { guard, requireBrand } from "@/lib/auth/workspace";
import { TAG_MODEL } from "@/lib/assets/tagging";
import { anthropicKeyFor, recordIfPlatform } from "@/lib/credentials/platform";

export const runtime = "nodejs";

const bodySchema = z.object({ brandId: z.string().uuid(), name: z.string().trim().min(1).max(160) });
/** 30 checks per user per 10 minutes (per server instance). */
const limiter = new RateLimiter(30, 10 * 60_000);

/**
 * POST /api/assets/events/clean-name { brandId, name } -> { name, client, eventType, changed, reason, source }
 * One small Haiku call with the workspace's own key, or the platform key while it has none (lib/credentials/platform.ts). It only suggests; without a key, or if
 * the call fails, the answer is the local tidy (source "local"). Never blocks an upload.
 */
export const POST = guard(async (req: NextRequest): Promise<NextResponse> => {
  const body = await req.json().catch(() => null);
  const access = await requireBrand((body as { brandId?: unknown } | null)?.brandId);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "invalid_body", details: parsed.error.flatten() }, { status: 400 });
  if (!limiter.allow(access.user.userId)) return NextResponse.json({ error: "rate_limited", message: "Too many name checks; try again in a few minutes." }, { status: 429 });
  const resolved = await anthropicKeyFor(access.workspaceId, "event_name").catch(() => null);
  const { cleaned, usage } = await cleanEventName(resolved?.key ?? null, parsed.data.name, access.name);
  await recordIfPlatform(resolved, { workspaceId: access.workspaceId, purpose: "event_name", model: TAG_MODEL, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens });
  return NextResponse.json(cleaned);
});
