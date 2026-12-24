import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { decideRequest, listRequests, type RequestSource, type RequestStatus } from "@/lib/auth/access-requests";
import { MemberError } from "@/lib/auth/members";
import { requireSupport } from "@/lib/auth/session";
import { guard } from "@/lib/auth/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One row of Support > Requests. */
export interface SupportAccessRequest {
  id: string;
  email: string;
  name: string | null;
  instagram: string | null;
  reason: string | null;
  source: RequestSource;
  status: RequestStatus;
  requestCount: number;
  createdAt: string;
}

async function listAll(): Promise<SupportAccessRequest[]> {
  return (await listRequests()).map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    instagram: r.instagram,
    reason: r.reason,
    source: r.source,
    status: r.status,
    requestCount: r.requestCount,
    createdAt: r.createdAt.toISOString(),
  }));
}

export const GET = guard(async (): Promise<NextResponse> => {
  try {
    await requireSupport();
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 403 });
  }
  return NextResponse.json({ requests: await listAll() });
});

const patchSchema = z.object({ id: z.string().uuid(), action: z.enum(["approve", "decline", "reopen"]) });

export const PATCH = guard(async (req: NextRequest): Promise<NextResponse> => {
  let me;
  try {
    me = await requireSupport();
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 403 });
  }
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  try {
    await decideRequest(parsed.data.id, parsed.data.action, me.userId);
  } catch (err) {
    if (err instanceof MemberError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err; // AccessError becomes its status in guard.
  }
  return NextResponse.json({ requests: await listAll() });
});
