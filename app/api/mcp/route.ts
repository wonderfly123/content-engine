import { withMcpBearer } from "@/lib/mcp/auth";
import { jsonResponse, preflight } from "@/lib/mcp/http";
import { handleMcpRequest } from "@/lib/mcp/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Claude's connector (MCP over Streamable HTTP, stateless). Signed in by OAuth bearer token; see lib/mcp/auth.ts. */
export const POST = withMcpBearer(handleMcpRequest);

// The server keeps no sessions, so there is no stream to open (GET) or session to end (DELETE).
const notAllowed = async () => jsonResponse({ error: "Method not allowed." }, { status: 405, headers: { Allow: "POST, OPTIONS" } });
export const GET = withMcpBearer(notAllowed);
export const DELETE = withMcpBearer(notAllowed);

export function OPTIONS(): Response {
  return preflight();
}
