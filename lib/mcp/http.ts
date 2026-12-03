/**
 * The web side of the connector that has no database or sign-in in it: which origin we are served
 * from, the OAuth discovery documents (RFC 9728 protected-resource metadata, and a relay of
 * Supabase's authorization-server metadata), and the CORS headers MCP clients need.
 */
import { MCP_PATH } from "@/lib/auth/access";

export { MCP_PATH };
export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";

/** Browser-based MCP clients call from other origins, so every connector response allows it. The token, not the origin, is the credential. */
export const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version, Accept",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Mcp-Session-Id",
  "Access-Control-Max-Age": "86400",
};

/** The public origin the request came in on (works on localhost, the vercel.app address and app.nekter.io). */
export function originFromRequest(req: Request): string {
  const url = new URL(req.url);
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host;
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const proto = (req.headers.get("x-forwarded-proto") ?? (local ? "http" : "https")).split(",")[0].trim();
  return `${proto}://${host}`;
}

/** Supabase's OAuth authorization server for this project, from its public URL. */
export function authorizationServerUrl(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, "")}/auth/v1`;
}

/** Where Supabase publishes the authorization server's discovery document. */
export function authorizationServerMetadataUrl(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, "")}/.well-known/oauth-authorization-server/auth/v1`;
}

export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  bearer_methods_supported: string[];
}

/** RFC 9728: tells a client which server issues tokens for the connector. */
export function protectedResourceMetadata(origin: string, supabaseUrl: string): ProtectedResourceMetadata {
  return { resource: `${origin}${MCP_PATH}`, authorization_servers: [authorizationServerUrl(supabaseUrl)], bearer_methods_supported: ["header"] };
}

/** The WWW-Authenticate value that points an unauthenticated client at the metadata (RFC 9728 section 5.1). */
export function wwwAuthenticate(origin: string): string {
  return `Bearer resource_metadata="${origin}${PROTECTED_RESOURCE_PATH}"`;
}

/** A JSON response with the CORS headers. */
export function jsonResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS, ...init.headers },
  });
}

/** The answer to a CORS preflight. */
export function preflight(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

/** A copy of a response with the CORS headers added. */
export function withCors(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
