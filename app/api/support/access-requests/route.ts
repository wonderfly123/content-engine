import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import {
  countRequests,
  decideRequest,
  listRequestEmails,
  listRequestsPage,
  REQUESTS_PAGE_SIZE,
  type RequestCounts,
  type RequestSource,
  type RequestStatus,
} from "@/lib/auth/access-requests";
import { MemberError } from "@/lib/auth/members";
import { requireSupport } from "@/lib/auth/session";
import { guard } from "@/lib/auth/workspace";
import { sendApprovedEmail } from "@/lib/mail/access-mail";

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

/** One page of one status, plus the count of every status. */
export interface SupportRequestsView {
  requests: SupportAccessRequest[];
  counts: RequestCounts;
  page: number;
  pageSize: number;
  total: number;
  /** Only after an approval that changed the request: whether the "you're in" email went. */
  emailSent?: boolean;
}

async function view(status: RequestStatus, page: number): Promise<SupportRequestsView> {
  const [rows, counts] = await Promise.all([listRequestsPage(status, page), countRequests()]);
  const requests = rows.map((r) => ({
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
  return { requests, counts, page, pageSize: REQUESTS_PAGE_SIZE, total: counts[status] };
}

const statusSchema = z.enum(["new", "approved", "joined", "declined"]).default("new");
const pageSchema = z.number().int().min(1).max(1_000_000);
const querySchema = z.object({ status: statusSchema, page: z.coerce.number().pipe(pageSchema).default(1), emails: z.literal("1").optional() });

export const GET = guard(async (req: NextRequest): Promise<NextResponse> => {
  try {
    await requireSupport();
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 403 });
  }
  const parsed = querySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  const { status, page, emails } = parsed.data;
  if (emails) return NextResponse.json({ emails: await listRequestEmails(status) });
  return NextResponse.json(await view(status, page));
});

/** `status` and `page` are the view the person is looking at; it is what the answer holds. */
const patchSchema = z.object({
  id: z.string().uuid(),
  action: z.enum(["approve", "decline", "reopen"]),
  status: statusSchema,
  page: pageSchema.default(1),
});

export const PATCH = guard(async (req: NextRequest): Promise<NextResponse> => {
  let me;
  try {
    me = await requireSupport();
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 403 });
  }
  const parsed = patchSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request" }, { status: 400 });
  let newlyApproved: string | null;
  try {
    ({ newlyApproved } = await decideRequest(parsed.data.id, parsed.data.action, me.userId));
  } catch (err) {
    if (err instanceof MemberError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err; // AccessError becomes its status in guard.
  }
  // The approval is saved by now: a mail failure only shows as `emailSent: false`.
  let emailSent: boolean | undefined;
  if (newlyApproved) {
    const result = await sendApprovedEmail({ email: newlyApproved }).catch((err) => ({ sent: false as const, reason: (err as Error).message }));
    if (!result.sent) console.warn(`[access-requests] "you're in" email not sent: ${result.reason}`);
    emailSent = result.sent;
  }
  return NextResponse.json({ ...(await view(parsed.data.status, parsed.data.page)), ...(emailSent === undefined ? {} : { emailSent }) });
});
