/**
 * The MCP server itself: stateless Streamable HTTP. Every request gets its own server and
 * transport (no sessions, nothing to resume), and answers with plain JSON rather than a stream.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { SITE } from "@/lib/site";
import { realDeps } from "./deps";
import { withCors } from "./http";
import { registerTools } from "./registry";
import { allTools } from "./tools";

export function createMcpServer(): McpServer {
  const server = new McpServer(
    { name: "nekter", title: SITE.productName, version: "1.0.0" },
    { instructions: "Nekter: a brand's content, assets and analytics. Start with whoami and list_brands; most tools take a brand slug or id." },
  );
  registerTools(server, allTools, realDeps);
  return server;
}

/** Handles one MCP request (the caller has already been signed in). */
export async function handleMcpRequest(req: Request): Promise<Response> {
  const server = createMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return withCors(await transport.handleRequest(req));
  } finally {
    await server.close().catch(() => undefined);
  }
}
