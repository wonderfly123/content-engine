import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const idSchema = z.string().regex(/^[A-Za-z0-9_-]{8,200}$/);

/**
 * The consent page's Approve and Deny buttons post here. Supabase checks that the request belongs to
 * the signed-in user (session cookie) and answers with where to send the browser: the app's own
 * address, carrying a code or an error. Only a form posted from our own pages is accepted.
 */
export async function POST(req: NextRequest): Promise<NextResponse> {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let sameSite = false;
  try {
    sameSite = Boolean(origin && host && new URL(origin).host === host);
  } catch {
    // A malformed Origin is refused below.
  }
  if (!sameSite) return NextResponse.json({ error: "Not allowed." }, { status: 403 });

  const form = await req.formData().catch(() => null);
  const id = idSchema.safeParse(form?.get("authorization_id"));
  if (!form || !id.success) return NextResponse.redirect(new URL("/oauth/consent", req.nextUrl.origin), 303);

  const supabase = await createClient();
  const { data, error } =
    form.get("decision") === "approve"
      ? await supabase.auth.oauth.approveAuthorization(id.data, { skipBrowserRedirect: true })
      : await supabase.auth.oauth.denyAuthorization(id.data, { skipBrowserRedirect: true });
  if (error || !data?.redirect_url) {
    return NextResponse.redirect(new URL(`/oauth/consent?authorization_id=${encodeURIComponent(id.data)}&failed=1`, req.nextUrl.origin), 303);
  }
  return NextResponse.redirect(data.redirect_url, 303);
}
