/**
 * Sign-in for the connector endpoint. The middleware lets /api/mcp through without a session
 * (Claude has no cookie), so the check happens here: a verified Supabase access token in the
 * Authorization header, for an active user. Cookies are not accepted on this endpoint.
 */
import { bearerFrom } from "@/lib/auth/access";
import { getAccess } from "@/lib/auth/session";
import { jsonResponse, originFromRequest, wwwAuthenticate } from "./http";

/** Wraps the connector's handler: 401 (with the RFC 9728 pointer) without a valid token, 403 for an inactive user. */
export function withMcpBearer(handler: (req: Request) => Promise<Response>): (req: Request) => Promise<Response> {
  return async (req) => {
    const unauthorized = () =>
      jsonResponse({ error: "Sign in required." }, { status: 401, headers: { "WWW-Authenticate": wwwAuthenticate(originFromRequest(req)) } });
    if (!bearerFrom(req.headers.get("authorization"))) return unauthorized();
    const access = await getAccess();
    if (!access) return unauthorized();
    if (access.status !== "active") return jsonResponse({ error: "Your access is not active." }, { status: 403 });
    return handler(req);
  };
}
