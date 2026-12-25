import { NextResponse } from "next/server";
import { asc } from "drizzle-orm";
import { AccessError, guard, requireUser } from "@/lib/auth/workspace";
import { chatsEnabled } from "@/lib/brands/chats";
import { listConnections } from "@/lib/connections/check";
import { db, schema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface SupportBrand {
  id: string;
  name: string;
  /** The organization the brand belongs to (the column keeps its old name). */
  workspaceId: string;
  /** Whether Chats is on for the brand (Nekter Support switches it here). */
  chatsEnabled: boolean;
}

/** Every brand on the platform, so brands with nothing connected still show. Nekter Support only. */
async function allBrands(): Promise<SupportBrand[]> {
  const rows = await db
    .select({ id: schema.brands.id, name: schema.brands.name, workspaceId: schema.brands.workspaceId, settings: schema.brands.settingsJson })
    .from(schema.brands)
    .orderBy(asc(schema.brands.name));
  return rows.map(({ settings, ...brand }) => ({ ...brand, chatsEnabled: chatsEnabled(settings) }));
}

/** Each brand's social connections as last checked (the hourly check records them) and its Chats switch; shown on Support > Organizations. */
export const GET = guard(async (): Promise<NextResponse> => {
  if ((await requireUser()).role !== "support") throw new AccessError(403, "Nekter Support only.");
  return NextResponse.json({ connections: await listConnections(), brands: await allBrands() });
});
