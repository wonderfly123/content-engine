import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { accessFromClaims, bearerFrom, decideAccess, hostRedirect, isConnectorPath } from "@/lib/auth/access";
import { loginRedirectSearch } from "@/lib/auth/return-path";
import { SITE } from "@/lib/site";
import { supabaseEnv } from "@/lib/supabase/env";

export const config = {
  // Run on everything except cron routes (they auth via CRON_SECRET header),
  // static assets, the landing page's demo video, and Next internals.
  matcher: [
    "/((?!api/cron|_next/static|_next/image|favicon.ico|brand/nekter-demo\\.mp4$|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico)).*)",
  ],
};

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Optional outer gate: shared browser login, enforced only while BASIC_AUTH_USER/PASSWORD are set.
 * Kept in front of sign-in until the first Nekter Support account exists; remove the two env vars to drop it.
 */
function basicAuthFailure(req: NextRequest): NextResponse | null {
  const user = process.env.BASIC_AUTH_USER;
  const pass = process.env.BASIC_AUTH_PASSWORD;
  if (!user || !pass) return null;

  const header = req.headers.get("authorization");
  if (header?.startsWith("Basic ")) {
    try {
      const decoded = atob(header.slice(6));
      const idx = decoded.indexOf(":");
      if (idx !== -1 && timingSafeEqual(decoded.slice(0, idx), user) && timingSafeEqual(decoded.slice(idx + 1), pass)) {
        return null;
      }
    } catch {
      // fall through to 401
    }
  }
  return new NextResponse("Authentication required.", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Content Engine"' },
  });
}

export async function middleware(req: NextRequest) {
  // Public website on nekter.io, the app on app.nekter.io.
  const moveTo = hostRedirect(req.headers.get("host") ?? "", req.nextUrl.pathname, SITE.siteHost, SITE.appHost);
  if (moveTo) {
    const target = moveTo.startsWith("http") ? new URL(moveTo) : new URL(moveTo, req.nextUrl);
    if (moveTo.startsWith("http")) target.search = req.nextUrl.search;
    return NextResponse.redirect(target, 308);
  }

  // Claude's connector and OAuth discovery cannot answer a Basic prompt; they prove themselves with the
  // OAuth bearer token (see the public prefixes in lib/auth/access.ts).
  const blocked = isConnectorPath(req.nextUrl.pathname) ? null : basicAuthFailure(req);
  if (blocked) return blocked;

  const env = supabaseEnv();
  if (!env) {
    // Sign-in is not configured. Never serve the app wide open in production.
    if (process.env.NODE_ENV === "production" && !process.env.BASIC_AUTH_USER) {
      return new NextResponse("Server misconfigured: no sign-in method is set up.", { status: 500 });
    }
    return NextResponse.next();
  }

  // Refresh the session cookie and read the verified claims in one pass.
  let response = NextResponse.next({ request: req });
  const supabase = createServerClient(env.url, env.key, {
    cookies: {
      getAll() {
        return req.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => req.cookies.set(name, value));
        response = NextResponse.next({ request: req });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });
  // Do not run code between createServerClient and getClaims (Supabase guidance).
  // The native app sends its access token instead of cookies.
  const bearer = bearerFrom(req.headers.get("authorization"));
  // A malformed token makes getClaims throw; that is simply "not signed in", never a server error.
  const { data } = bearer ? await supabase.auth.getClaims(bearer).catch(() => ({ data: null })) : await supabase.auth.getClaims();
  const access = accessFromClaims(data?.claims as Record<string, unknown> | undefined);

  const decision = decideAccess(req.nextUrl.pathname, access);
  if (decision.kind === "allow") return response;
  if (decision.kind === "deny") {
    return NextResponse.json({ error: decision.message }, { status: decision.status });
  }
  const url = req.nextUrl.clone();
  url.pathname = decision.to;
  // The query is dropped, except where we want to come back after signing in (the consent page).
  url.search = decision.to === "/login" ? loginRedirectSearch(req.nextUrl.pathname, req.nextUrl.search) : "";
  // A permanent move (the old /admin addresses) keeps the query; the others drop it.
  if (decision.status) url.search = req.nextUrl.search;
  const redirect = NextResponse.redirect(url, decision.status ?? 307);
  // Carry any refreshed session cookies onto the redirect.
  response.cookies.getAll().forEach((c) => redirect.cookies.set(c));
  return redirect;
}
