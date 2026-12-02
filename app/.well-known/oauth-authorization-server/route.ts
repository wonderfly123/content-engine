import { supabaseEnv } from "@/lib/supabase/env";
import { authorizationServerMetadataUrl, jsonResponse, preflight } from "@/lib/mcp/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Some MCP clients ask the connector's own host for the authorization server's metadata instead of
 * following the protected-resource document. Relay Supabase's discovery document (briefly cached).
 */
export async function GET(): Promise<Response> {
  const env = supabaseEnv();
  if (!env) return jsonResponse({ error: "Sign-in is not configured." }, { status: 503 });
  try {
    const upstream = await fetch(authorizationServerMetadataUrl(env.url), { next: { revalidate: 300 } });
    if (!upstream.ok) return jsonResponse({ error: "Sign-in server is not available." }, { status: 502 });
    return jsonResponse(await upstream.json(), { headers: { "Cache-Control": "public, max-age=300" } });
  } catch {
    return jsonResponse({ error: "Sign-in server is not available." }, { status: 502 });
  }
}

export function OPTIONS(): Response {
  return preflight();
}
