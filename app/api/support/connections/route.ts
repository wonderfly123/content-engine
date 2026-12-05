import { NextResponse } from "next/server";
import { asc } from "drizzle-orm";
import { AccessError, guard, requireUser } from "@/lib/auth/workspace";
import { listConnections } from "@/lib/connections/check";
import { db, schema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface SupportBrand {
  id: string;
  name: string;
  /** The organization the brand belongs to (the column keeps its old name). */
  workspaceId: string;
}

/** Every brand on the platform, so brands with nothing connected still show. Nekter Support only. */
async function allBrands(): Promise<SupportBrand[]> {
  return db.select({ id: schema.brands.id, name: schema.brands.name, workspaceId: schema.brands.workspaceId }).from(schema.brands).orderBy(asc(schema.brands.name));
}

/** Each brand's social connections as last checked (the hourly check records them). Read-only; shown on Support > Organizations. */
export const GET = guard(async (): Promise<NextResponse> => {
  if ((await requireUser()).role !== "support") throw new AccessError(403, "Nekter Support only.");
  return NextResponse.json({ connections: await listConnections(), brands: await allBrands() });
});
