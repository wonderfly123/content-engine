import { NextResponse, type NextRequest } from "next/server";
import { finishSignIn } from "@/lib/auth/finish-sign-in";
import { RESET_PATH, UPDATE_PASSWORD_PATH } from "@/lib/auth/password-reset";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Google, and the link in a confirmation or password reset email, send the user back here. Exchange the code for
 * a session, then set the person up if this is their first time.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const url = request.nextUrl.clone();
  const code = url.searchParams.get("code");
  const next = url.searchParams.get("next");
  const fail = (reason: string) => {
    // A reset link that is old, used, or opened in another browser goes back to where a new one is asked for.
    const reset = next === UPDATE_PASSWORD_PATH;
    url.pathname = reset ? RESET_PATH : "/login";
    url.search = `?error=${reason}`;
    return NextResponse.redirect(url);
  };
  if (!code) return fail("1");

  const supabase = await createClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) return fail("1");

  const to = await finishSignIn(supabase, data.user, next);
  if (!to) return fail("setup");
  // `to` is a same-site path from safeNext and may carry a query (the consent page needs its id).
  return NextResponse.redirect(new URL(to, url.origin));
}
