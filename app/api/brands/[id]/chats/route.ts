/**
 * /api/brands/[id]/chats: Chats on or off for one brand (Settings > Chats, lib/brands/chats.ts).
 *   GET   -> { enabled, canEdit }   any member of the brand's workspace
 *   PATCH -> { enabled }            an organization admin only (403 for everyone else), checked here on the server
 * Turning it off hides Chats for the brand and refuses every chat route (lib/auth/chats.ts); the
 * threads already made are kept, and turning it on again brings them back.
 */
import { eq, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { atLeast, type OrganizationRole } from "@/lib/auth/roles";
import { AccessError, guard, ORGANIZATION_ADMIN_ONLY, requireBrand } from "@/lib/auth/workspace";
import { chatsEnabled } from "@/lib/brands/chats";
import { db, schema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const answer = async (brandId: string, role: OrganizationRole) => {
  const [row] = await db.select({ settings: schema.brands.settingsJson }).from(schema.brands).where(eq(schema.brands.id, brandId)).limit(1);
  return NextResponse.json({ enabled: chatsEnabled(row?.settings), canEdit: atLeast(role, "organization_admin") });
};

export const GET = guard(async (_req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const access = await requireBrand((await params).id);
  return answer(access.brandId, access.role);
});

const bodySchema = z.object({ enabled: z.boolean() });

export const PATCH = guard(async (req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const access = await requireBrand((await params).id);
  if (!atLeast(access.role, "organization_admin")) throw new AccessError(403, ORGANIZATION_ADMIN_ONLY);
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Say whether Chats is on or off." }, { status: 400 });
  await db
    .update(schema.brands)
    .set({
      settingsJson: sql`coalesce(${schema.brands.settingsJson}, '{}'::jsonb) || jsonb_build_object('chatsEnabled', ${parsed.data.enabled}::boolean)`,
      updatedAt: new Date(),
    })
    .where(eq(schema.brands.id, access.brandId));
  return answer(access.brandId, access.role);
});
