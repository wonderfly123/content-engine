import { NextResponse } from "next/server";
import { asc } from "drizzle-orm";
import { AccessError, guard, requireUser } from "@/lib/auth/workspace";
import { checkConnections, listConnections } from "@/lib/connections/check";
import { db, schema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface SupportBrand {
  id: string;
  name: string;
}

/** Every brand on the platform, so brands with nothing connected still show. Nekter Support only. */
async function allBrands(): Promise<SupportBrand[]> {
  return db.select({ id: schema.brands.id, name: schema.brands.name }).from(schema.brands).orderBy(asc(schema.brands.name));
}

export const GET = guard(async (): Promise<NextResponse> => {
  if ((await requireUser()).role !== "support") throw new AccessError(403, "Nekter Support only.");
  return NextResponse.json({ connections: await listConnections(), brands: await allBrands() });
});

/** "Check now" from the Social accounts tab. */
export const POST = guard(async (): Promise<NextResponse> => {
  if ((await requireUser()).role !== "support") throw new AccessError(403, "Nekter Support only.");
  return NextResponse.json({ connections: await checkConnections(), brands: await allBrands() });
});
