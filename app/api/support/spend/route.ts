import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { AccessError, guard, requireUser } from "@/lib/auth/workspace";
import { currentMonth, organizationSpend, parseMonth, R2_USD_PER_GB_MONTH, saveServiceCost, SERVICES, serviceSpend, type OrganizationSpend, type ServiceSpend } from "@/lib/support/spend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface SpendView {
  month: string;
  r2UsdPerGbMonth: number;
  organizations: OrganizationSpend;
  services: ServiceSpend;
}

async function requireSupportPerson() {
  const me = await requireUser();
  if (me.role !== "support") throw new AccessError(403, "Nekter Support only.");
  return me;
}

async function view(month: string): Promise<SpendView> {
  const organizations = await organizationSpend(month);
  return { month, r2UsdPerGbMonth: R2_USD_PER_GB_MONTH, organizations, services: await serviceSpend(month, organizations) };
}

/** What each organization and each service cost in a month (?month=2026-12, default this month). Nekter Support only. */
export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  await requireSupportPerson();
  const asked = req.nextUrl.searchParams.get("month");
  const month = asked === null ? currentMonth() : parseMonth(asked);
  if (!month) return NextResponse.json({ error: "The month must look like 2026-12." }, { status: 400 });
  return NextResponse.json(await view(month));
});

const putSchema = z.object({
  month: z.string(),
  service: z.enum(SERVICES),
  amountUsd: z.number().finite().min(0).max(10_000_000),
  note: z.string().max(500).nullable().optional(),
});

/** Types in what an "entered" service cost in a month (replaces any earlier figure). Nekter Support only. */
export const PUT = guard(async (req: NextRequest): Promise<NextResponse> => {
  await requireSupportPerson();
  const parsed = putSchema.safeParse(await req.json().catch(() => null));
  const month = parsed.success ? parseMonth(parsed.data.month) : null;
  if (!parsed.success || !month) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  try {
    await saveServiceCost(month, parsed.data.service, parsed.data.amountUsd, parsed.data.note ?? null);
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 400 });
  }
  return NextResponse.json(await view(month));
});
