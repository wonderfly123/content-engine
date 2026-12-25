/**
 * /api/brands/[id]/chats: Chats on or off for one brand (Support > Organizations, lib/brands/chats.ts).
 *   GET   -> { enabled, canEdit }   any member of the brand's organization
 *   PATCH -> { enabled }            Nekter Support only, for any brand (403 for the brand's own people, 404 for anyone else's brand);
 *                                   refused while viewing an organization, which is read-only
 * Turning it off hides Chats for the brand and refuses every chat route (lib/auth/chats.ts); the
 * threads already made are kept, and turning it on again brings them back.
 */
import { eq, sql } from "drizzle-orm";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import type { Access } from "@/lib/auth/access";
import { activeView } from "@/lib/auth/support-view";
import { AccessError, guard, requireBrand, requireUser } from "@/lib/auth/workspace";
import { chatsEnabled } from "@/lib/brands/chats";
import { db, schema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUPPORT_ONLY = "Only Nekter Support can turn Chats on or off.";

/** Nekter Support, signed in as themself and not viewing an organization. */
const maySwitch = async (user: Access) => user.role === "support" && !(await activeView(user));

const answer = async (brandId: string, canEdit: boolean) => {
  const [row] = await db.select({ settings: schema.brands.settingsJson }).from(schema.brands).where(eq(schema.brands.id, brandId)).limit(1);
  return NextResponse.json({ enabled: chatsEnabled(row?.settings), canEdit });
};

export const GET = guard(async (_req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const access = await requireBrand((await params).id);
  return answer(access.brandId, await maySwitch(access.user));
});

const bodySchema = z.object({ enabled: z.boolean() });

export const PATCH = guard(async (req: NextRequest, { params }: Ctx): Promise<NextResponse> => {
  const user = await requireUser();
  const { id } = await params;
  if (!(await maySwitch(user))) {
    // 404 first for a brand that is not theirs, so the refusal says nothing about it.
    await requireBrand(id);
    throw new AccessError(403, SUPPORT_ONLY);
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Say whether Chats is on or off." }, { status: 400 });
  const updated = UUID.test(id)
    ? await db
        .update(schema.brands)
        .set({
          settingsJson: sql`coalesce(${schema.brands.settingsJson}, '{}'::jsonb) || jsonb_build_object('chatsEnabled', ${parsed.data.enabled}::boolean)`,
          updatedAt: new Date(),
        })
        .where(eq(schema.brands.id, id))
        .returning({ id: schema.brands.id })
    : [];
  if (updated.length === 0) return NextResponse.json({ error: "Not found." }, { status: 404 });
  return answer(id, true);
});
