import { NextResponse } from "next/server";
import { desc, eq, gte, sql } from "drizzle-orm";
import { AccessError, guard, requireUser } from "@/lib/auth/workspace";
import { monthlyAllowanceUsd, monthStart, sharedKeyMode, type SharedKeyMode } from "@/lib/credentials/platform";
import { db, schema } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const { platformKeyUsage, workspaces } = schema;

export interface PlatformUsageRow {
  workspaceId: string;
  workspace: string;
  purposes: string[];
  calls: number;
  totalUsd: number;
}

export interface PlatformUsageView {
  /** Whether a shared key is set at all. */
  on: boolean;
  /** Where the shared key comes from: the environment, one organization's stored key (the old way), or nowhere. Never the key. */
  mode: SharedKeyMode;
  allowanceUsd: number;
  monthStart: string;
  rows: PlatformUsageRow[];
}

/** This calendar month's spend on the platform key, per organization, biggest first. Nekter Support only. */
export const GET = guard(async (): Promise<NextResponse> => {
  const me = await requireUser();
  if (me.role !== "support") throw new AccessError(403, "Nekter Support only.");
  const since = monthStart();
  const total = sql<string>`coalesce(sum(${platformKeyUsage.costUsd}), 0)`;
  const rows = await db
    .select({
      workspaceId: platformKeyUsage.workspaceId,
      workspace: workspaces.name,
      purposes: sql<string[]>`array_agg(distinct ${platformKeyUsage.purpose})`,
      calls: sql<number>`count(*)::int`,
      total,
    })
    .from(platformKeyUsage)
    .innerJoin(workspaces, eq(workspaces.id, platformKeyUsage.workspaceId))
    .where(gte(platformKeyUsage.createdAt, since))
    .groupBy(platformKeyUsage.workspaceId, workspaces.name)
    .orderBy(desc(total));
  const view: PlatformUsageView = {
    on: sharedKeyMode() !== "off",
    mode: sharedKeyMode(),
    allowanceUsd: monthlyAllowanceUsd(),
    monthStart: since.toISOString(),
    rows: rows.map((r) => ({ workspaceId: r.workspaceId, workspace: r.workspace, purposes: [...(r.purposes ?? [])].sort(), calls: Number(r.calls), totalUsd: Number(r.total) })),
  };
  return NextResponse.json(view);
});
