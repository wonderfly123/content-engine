import { supabaseEnv } from "@/lib/supabase/env";
import { jsonResponse, originFromRequest, preflight, protectedResourceMetadata } from "@/lib/mcp/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** OAuth protected-resource metadata (RFC 9728): public, so a client can find where to sign in. */
export function GET(req: Request): Response {
  const env = supabaseEnv();
  if (!env) return jsonResponse({ error: "Sign-in is not configured." }, { status: 503 });
  return jsonResponse(protectedResourceMetadata(originFromRequest(req), env.url), { headers: { "Cache-Control": "public, max-age=300" } });
}

export function OPTIONS(): Response {
  return preflight();
}
